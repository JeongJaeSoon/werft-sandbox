import { Router } from "express";
import { z } from "zod";
import { calculateOrderTotal } from "../lib/pricing.js";
import { buildReceipt } from "../lib/receipt.js";
import * as store from "../store/orders.js";

const DELIVERY_NOTE_MAX_LENGTH = 200;

const createSchema = z.object({
  customerId: z.string().min(1),
  discountPercent: z.number().min(0).max(100).default(0),
  deliveryNote: z.string().trim().max(DELIVERY_NOTE_MAX_LENGTH).nullish(),
  items: z
    .array(z.object({ sku: z.string().min(1), quantity: z.number().int().positive(), unitPrice: z.number().int() }))
    .nonempty(),
});

export const ordersRouter = Router();

ordersRouter.post("/", (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.errors });
  const { customerId, items, discountPercent, deliveryNote } = parsed.data;
  const order = store.insert(customerId, items, discountPercent, deliveryNote ?? null);
  res.status(201).json({ ...order, total: calculateOrderTotal(order.items, order.discountPercent) });
});

const listSchema = z
  .object({
    status: z.enum(["open", "paid", "cancelled"]).optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .refine((q) => !q.from || !q.to || Date.parse(q.from) <= Date.parse(q.to), {
    message: "from must not be after to",
    path: ["from"],
  });

ordersRouter.get("/", (req, res) => {
  const parsed = listSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.errors });
  const { items, total } = store.list(parsed.data);
  const { page, pageSize } = parsed.data;
  res.json({
    data: items.map((order) => ({ ...order, total: calculateOrderTotal(order.items, order.discountPercent) })),
    page,
    pageSize,
    total,
    totalPages: Math.ceil(total / pageSize),
  });
});

ordersRouter.get("/:id", (req, res) => {
  const order = store.find(req.params.id);
  if (!order) return res.status(404).json({ error: "not found" });
  res.json({ ...order, receipt: buildReceipt(order) });
});

const deliveryNoteSchema = z.object({
  deliveryNote: z.string().trim().max(DELIVERY_NOTE_MAX_LENGTH).nullable(),
});

ordersRouter.patch("/:id/delivery-note", (req, res) => {
  const parsed = deliveryNoteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.errors });
  const current = store.find(req.params.id);
  if (!current) return res.status(404).json({ error: "not found" });
  if (current.status === "cancelled") return res.status(409).json({ error: "order cancelled" });
  const note = parsed.data.deliveryNote === "" ? null : parsed.data.deliveryNote;
  res.json(store.setDeliveryNote(current.id, note));
});

ordersRouter.post("/:id/cancel", (req, res) => {
  const current = store.find(req.params.id);
  if (!current) return res.status(404).json({ error: "not found" });
  if (current.status === "paid") return res.status(409).json({ error: "already paid" });
  res.json(store.setStatus(current.id, "cancelled"));
});
