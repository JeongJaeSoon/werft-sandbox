import { createApp } from "./app.js";

createApp().listen(Number(process.env.PORT ?? 3000), () => console.log("orders-api listening"));
