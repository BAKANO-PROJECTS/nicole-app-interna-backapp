import type { Request, Response, NextFunction } from "express";
import { WarehouseMovementModel } from "../models/warehouse-movement.model";
import { Types } from "mongoose";
import { createManagerBatch, createManagerMovement } from "../services/warehouse-manager.service";

interface IAuthRequest extends Request {
  user?: any;
}

// --- Create Movement --- (stock atómico: services/warehouse-manager.service.ts)
async function createMovement(req: IAuthRequest, res: Response, next: NextFunction) {
  try {
    const userId = req.user?.id || req.body.user;
    if (!userId) {
      return res.status(401).send({ message: "User authentication required." });
    }
    const { movement, currentStock } = await createManagerMovement(req.body, userId);
    return res.status(201).send({ message: "Movement created successfully.", movement, currentStock });
  } catch (error: any) {
    if (error?.status === 400 || error?.status === 404) return res.status(error.status).send({ message: error.message });
    console.error("Error creating warehouse movement:", error);
    next(error);
  }
}

// --- Stock by location (aggregated from movements) ---
async function getStockByLocation(req: Request, res: Response, next: NextFunction) {
  try {
    const { rawMaterialId } = req.params as Record<string, string>;

    if (!Types.ObjectId.isValid(rawMaterialId)) {
      return res.status(400).send({ message: "Invalid raw material ID." });
    }

    const result = await WarehouseMovementModel.aggregate([
      { $match: { rawMaterial: new Types.ObjectId(rawMaterialId) } },
      {
        $group: {
          _id:     { $ifNull: ["$receptionPoint", "__sin_bodega__"] },
          inQty:   { $sum: { $cond: [{ $eq: ["$type", "IN"] },             "$quantity", 0] } },
          outQty:  { $sum: { $cond: [{ $in: ["$type", ["OUT", "LOSS"]] }, "$quantity", 0] } },
        },
      },
      {
        $project: {
          _id: 0,
          location: "$_id",
          stock: { $subtract: ["$inQty", "$outQty"] },
        },
      },
      { $match: { stock: { $gt: 0 }, location: { $ne: "__sin_bodega__" } } },
      { $sort: { stock: -1 } },
    ]);

    return res.status(200).send({ data: result });
  } catch (error) {
    next(error);
  }
}

// --- Get Movements (History) ---
async function getMovements(req: Request, res: Response, next: NextFunction) {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const skip = (page - 1) * limit;

    const query: any = {};
    if (req.query.type) query.type = req.query.type;
    if (req.query.materialId) query.rawMaterial = req.query.materialId;
    if (req.query.receptionPoint) query.receptionPoint = req.query.receptionPoint;

    if (req.query.startDate || req.query.endDate) {
      query.date = {};
      if (req.query.startDate) {
        query.date.$gte = new Date(`${req.query.startDate}T00:00:00-05:00`);
      }
      if (req.query.endDate) {
        query.date.$lte = new Date(`${req.query.endDate}T23:59:59-05:00`);
      }
    }

    // Build aggregate match (same filters, but rawMaterial must be ObjectId)
    const aggregateMatch: any = { ...query };
    if (aggregateMatch.rawMaterial) {
      aggregateMatch.rawMaterial = new Types.ObjectId(aggregateMatch.rawMaterial);
    }

    const [movements, total, aggregates] = await Promise.all([
      WarehouseMovementModel.find(query)
        .sort({ date: -1 })
        .skip(skip)
        .limit(limit)
        .populate("rawMaterial", "name unit cost quantity")
        .populate("provider", "name")
        .populate("user", "name"),
      WarehouseMovementModel.countDocuments(query),
      WarehouseMovementModel.aggregate([
        { $match: aggregateMatch },
        {
          $group: {
            _id: {
              type: "$type",
              receptionPoint: { $ifNull: ["$receptionPoint", "__sin_bodega__"] },
            },
            totalValue: { $sum: "$totalValue" },
            count: { $sum: 1 },
          },
        },
        { $sort: { "_id.receptionPoint": 1, "_id.type": 1 } },
      ]),
    ]);

    return res.status(200).send({
      movements,
      total,
      page,
      pages: Math.ceil(total / limit),
      aggregates,
    });
  } catch (error) {
    console.error("Error fetching warehouse movements:", error);
    next(error);
  }
}

// --- Create Batch --- (stock atómico: o entra todo el lote o no queda nada a medias)
async function createBatch(req: IAuthRequest, res: Response, next: NextFunction) {
  try {
    const userId = req.user?.id || req.body.user;
    if (!userId) {
      return res.status(401).send({ message: "User authentication required." });
    }
    const result = await createManagerBatch(req.body, userId);
    return res.status(201).send(result);
  } catch (error: any) {
    if (error?.status === 400 || error?.status === 404) return res.status(error.status).send({ message: error.message });
    console.error("Error creating batch warehouse movements:", error);
    next(error);
  }
}

// --- Get Invoices ---
async function getInvoices(req: Request, res: Response, next: NextFunction) {
  try {
    const { paid } = req.query;
    const matchStage: any = {
      type: "IN",
      invoiceRef: { $exists: true, $ne: null },
    };
    if (paid === "true") matchStage.isPaid = true;
    else if (paid === "false") matchStage.isPaid = false;

    const result = await WarehouseMovementModel.aggregate([
      { $match: matchStage },
      {
        $group: {
          _id: "$invoiceRef",
          invoiceDueDate: { $first: "$invoiceDueDate" },
          isPaid:         { $first: "$isPaid" },
          provider:       { $first: "$provider" },
          totalValue:     { $sum: "$totalValue" },
          count:          { $sum: 1 },
          rawMaterials:   { $addToSet: "$rawMaterial" },
          batchId:        { $first: "$batchId" },
        },
      },
      {
        $lookup: {
          from: "rawmaterials",
          localField: "rawMaterials",
          foreignField: "_id",
          as: "materialDocs",
        },
      },
      {
        $lookup: {
          from: "providers",
          localField: "provider",
          foreignField: "_id",
          as: "providerDocs",
        },
      },
      {
        $addFields: {
          materials: "$materialDocs.name",
          provider: { $arrayElemAt: ["$providerDocs", 0] },
        },
      },
      {
        $project: {
          rawMaterials: 0,
          materialDocs: 0,
          providerDocs: 0,
        },
      },
      { $sort: { invoiceDueDate: 1 } },
    ]);

    return res.status(200).send({ data: result });
  } catch (error) {
    console.error("Error fetching invoices:", error);
    next(error);
  }
}

// --- Mark Invoice Paid ---
async function markInvoicePaid(req: Request, res: Response, next: NextFunction) {
  try {
    const { invoiceRef } = req.params;
    const result = await WarehouseMovementModel.updateMany(
      { invoiceRef, type: "IN" },
      { $set: { isPaid: true } }
    );
    return res.status(200).send({ modifiedCount: result.modifiedCount });
  } catch (error) {
    console.error("Error marking invoice as paid:", error);
    next(error);
  }
}

export { createMovement, getMovements, getStockByLocation, createBatch, getInvoices, markInvoicePaid };
