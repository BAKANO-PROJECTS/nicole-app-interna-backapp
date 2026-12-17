import { models } from "../models";

export function deliveryFilter(value: unknown) {
  switch (value) {
    case undefined: return {};
    case "all": return { deliveryType: "delivery" };
    case "true": return { deliveryType: "delivery", deliveryManaged: true };
    // Los pedidos anteriores a esta marca también están pendientes.
    case "false": return { deliveryType: "delivery", deliveryManaged: { $ne: true } };
    default: return null;
  }
}

/** Día UTC más reciente primero. Dentro del día, H:mm y HH:mm en orden y sin hora al final. */
export async function listByDeliveryTime(query: Record<string, unknown>, limit: number) {
  const time = { $convert: { input: "$deliveryTime", to: "string", onError: "", onNull: "" } };
  const date = { $convert: { input: "$deliveryDate", to: "date", onError: null } };
  const results = await models.orders.aggregate([
    { $match: query },
    {
      $set: {
        _day: { $dateToString: { date, format: "%Y-%m-%d" } },
        _slot: {
          $cond: [
            { $regexMatch: { input: time, regex: /^([01]?\d|2[0-3]):[0-5]\d$/ } },
            { $cond: [{ $eq: [{ $strLenCP: time }, 4] }, { $concat: ["0", time] }, time] },
            "24:00",
          ],
        },
      },
    },
    { $sort: { _day: -1, _slot: 1, createdAt: -1, _id: -1 } },
    { $limit: limit },
    { $unset: ["_day", "_slot"] },
  ]);
  // Conserva los defaults y la serialización de find() en pedidos históricos.
  return results.map((order) => models.orders.hydrate(order));
}
