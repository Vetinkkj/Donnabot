import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAdminStoreId } from "@/lib/current-store";
import { zeroStockMissingFromSpreadsheet } from "@/services/stock";

export const maxDuration = 60;

const bodySchema = z.object({ names: z.array(z.string().max(500)).min(1).max(50000) });

/**
 * "Esta planilha é o estoque completo da loja": depois da importação, zera o
 * estoque dos produtos que não vieram nela (saíram do sistema da loja).
 */
export async function POST(request: NextRequest) {
  try {
    const storeId = await getAdminStoreId();
    const parsed = bodySchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: "Lista de produtos vazia ou inválida" }, { status: 400 });

    const zeroed = await zeroStockMissingFromSpreadsheet(storeId, parsed.data.names);
    return NextResponse.json({ data: { zeroed } });
  } catch (error) {
    console.error("[POST /api/admin/products/import/reconcile]", error);
    return NextResponse.json({ error: "Erro ao zerar o estoque dos produtos fora da planilha" }, { status: 500 });
  }
}
