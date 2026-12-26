import { Router } from "express";
import { calculateOrderTotal } from "../lib/pricing.js";
import { requestPayment } from "../lib/payment-client.js";
import * as store from "../store/orders.js";

export const paymentsRouter = Router();

paymentsRouter.post("/:id", async (req, res) => {
  const order = store.find(req.params.id);
  if (!order || order.status !== "open") return res.status(404).json({ error: "no open order" });
  try {
    const paid = await requestPayment(order.id, calculateOrderTotal(order.items, order.discountPercent));
    if (!paid) return res.status(502).json({ error: "payment refused" });
  } catch {
    return res.status(502).json({ error: "payment server unreachable" });
  }
  res.json(store.setStatus(order.id, "paid"));
});
