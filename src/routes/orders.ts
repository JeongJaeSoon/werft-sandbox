import { Router } from "express";
import { z } from "zod";
import { calc2 } from "../lib/pricing.js";
import { buildReceipt } from "../lib/receipt.js";
import * as store from "../store/orders.js";

const createSchema = z.object({
  customerId: z.string().min(1),
  discountPercent: z.number().min(0).max(100).default(0),
  items: z
    .array(z.object({ sku: z.string().min(1), quantity: z.number().int().positive(), unitPrice: z.number().int() }))
    .nonempty(),
});

export const ordersRouter = Router();

ordersRouter.post("/", (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.errors });
  const { customerId, items, discountPercent } = parsed.data;
  const order = store.insert(customerId, items, discountPercent);
  res.status(201).json({ ...order, total: calc2(order.items, order.discountPercent) });
});

ordersRouter.get("/", (_req, res) => {
  res.json(store.all().map((order) => ({ ...order, total: calc2(order.items, order.discountPercent) })));
});

ordersRouter.get("/:id", (req, res) => {
  const order = store.find(req.params.id);
  if (!order) return res.status(404).json({ error: "not found" });
  res.json({ ...order, receipt: buildReceipt(order) });
});

ordersRouter.post("/:id/cancel", (req, res) => {
  const current = store.find(req.params.id);
  if (!current) return res.status(404).json({ error: "not found" });
  if (current.status === "paid") return res.status(409).json({ error: "already paid" });
  res.json(store.setStatus(current.id, "cancelled"));
});
