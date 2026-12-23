export type Stage = "production" | "pickup" | "route" | "thanks";
export type Action = "ready" | "depart" | "delivered" | "pause" | "resume" | "manual1" | "manual2" | "manual3" | "retry";
export interface Mark {
  delivery?: "queued" | "sent" | "delivered" | "read" | "failed" | "unknown";
  deliveryAt?: string;
  state: "pending" | "accepted" | "manual" | "error" | "unknown" | "processing" | "blocked";
  at?: string;
  by?: string;
  detail?: string;
}
export interface TrackingRow {
  id: string;
  code: string;
  time: string;
  type: "retiro" | "delivery";
  branch: string;
  name: string;
  phone: string;
  recipient: string;
  responsible: string;
  balance: number;
  production: string;
  alerts: string[];
  paused: boolean;
  readyAt?: string;
  delivered?: boolean;
  deliveredAt?: string;
  thanksDue?: string;
  m1: Mark;
  m2: Mark;
  thanks: Mark;
  actions: Action[];
}
export interface Board {
  trials?: { stage: Stage; mark: Mark }[];
  date: string;
  today: string;
  live: boolean;
  configured: boolean;
  canManage?: boolean;
  connection?: string;
  tested?: boolean;
  tests?: Stage[];
  enabled?: boolean;
  rows: TrackingRow[];
}
