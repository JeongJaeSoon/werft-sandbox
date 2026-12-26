export type OrderStatus = "open" | "paid" | "cancelled";

export interface Item {
  sku: string;
  quantity: number;
  unitPrice: number;
}

export interface Order {
  id: string;
  customerId: string;
  items: Item[];
  discountPercent: number;
  couponCode?: string;
  shippingNote: string | null;
  status: OrderStatus;
  createdAt: string;
}
