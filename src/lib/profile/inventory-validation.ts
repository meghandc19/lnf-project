import { z } from "zod";
import { ITEM_CATEGORIES } from "../items/categories.ts";

export const MAX_INVENTORY_ITEMS = 7;

export const inventoryItemSchema = z.object({
  name: z.string().trim().min(2).max(100),
  category: z.union([z.enum(ITEM_CATEGORIES), z.literal("")]).optional().nullable(),
  brand: z.string().trim().max(100).optional().nullable(),
  model: z.string().trim().max(100).optional().nullable(),
  color: z.string().trim().max(80).optional().nullable(),
  details: z.string().trim().max(500).optional().nullable(),
  privateIdentifier: z.string().trim().max(200).optional().nullable(),
}).strict();
