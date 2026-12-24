import express from "express";
import { ordersRouter } from "./routes/orders.js";
import { healthRouter } from "./routes/health.js";
import { paymentsRouter } from "./routes/payments.js";

export function createApp() {
  const app = express();
  app.use(express.json());
  app.use("/health", healthRouter);
  app.use("/orders", ordersRouter);
  app.use("/payments", paymentsRouter);
  return app;
}
