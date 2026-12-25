function paymentUrl(): string {
  const url = process.env.PAYMENT_URL;
  if (!url) throw new Error("PAYMENT_URL is not set");
  return url.replace(/\/+$/, "");
}

export async function requestPayment(orderId: string, amount: number): Promise<boolean> {
  const response = await fetch(`${paymentUrl()}/charges`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ orderId, amount }),
  });
  return response.ok;
}
