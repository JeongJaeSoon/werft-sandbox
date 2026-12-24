const PAYMENT_URL = "http://payments.internal.example.test:8080";

export async function requestPayment(orderId: string, amount: number): Promise<boolean> {
  const response = await fetch(`${PAYMENT_URL}/charges`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ orderId, amount }),
  });
  return response.ok;
}
