import { z } from "zod";
import { PIX_KEY_TYPES, normalizePixKey } from "@/lib/pix";

export const storeSettingsSchema = z.object({
  name: z.string().trim().min(1, "Nome da loja é obrigatório"),
  botName: z.string().trim().min(1, "Nome do bot é obrigatório"),
  phone: z.string().trim().optional().or(z.literal("")),
  address: z.string().trim().optional().or(z.literal("")),
  logoUrl: z.string().trim().url("URL inválida").optional().or(z.literal("")),
  welcomeMessage: z.string().trim().min(1, "Mensagem inicial é obrigatória"),
  paymentMessage: z.string().trim().min(1, "Mensagem de pagamento é obrigatória"),
  orderApprovedMessage: z.string().trim().min(1, "Mensagem de pedido aprovado é obrigatória"),
  // Opcional para chamadas antigas não apagarem o texto.
  notFoundMessage: z.string().trim().min(1, "Mensagem de peça não encontrada é obrigatória").optional(),
  // Vazio = sem texto de entrega (um atendente responde). Opcional para chamadas antigas não apagarem.
  deliveryMessage: z.string().trim().max(1000, "Mensagem de entrega longa demais").optional(),
  defaultMinStock: z.coerce.number().int().min(0, "Estoque mínimo não pode ser negativo"),
  // O formulário manda "true"/"false"; opcional para chamadas antigas não apagarem a escolha.
  showStockQuantity: z
    .union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")])
    .optional(),
  // Pix: opcional para chamadas antigas não apagarem. Chave vazia = sem Pix.
  pixKeyType: z.enum(PIX_KEY_TYPES).optional().or(z.literal("")),
  pixKey: z.string().trim().optional(),
  pixMerchantName: z.string().trim().max(60).optional(),
  pixCity: z.string().trim().max(60).optional(),
}).superRefine((data, ctx) => {
  if (!data.pixKey) return;
  if (!data.pixKeyType) {
    ctx.addIssue({ code: "custom", path: ["pixKeyType"], message: "Escolha o tipo da chave Pix" });
    return;
  }
  const normalized = normalizePixKey(data.pixKeyType, data.pixKey);
  if ("error" in normalized) ctx.addIssue({ code: "custom", path: ["pixKey"], message: normalized.error });
  if (!data.pixMerchantName) ctx.addIssue({ code: "custom", path: ["pixMerchantName"], message: "Informe o nome de quem recebe" });
  if (!data.pixCity) ctx.addIssue({ code: "custom", path: ["pixCity"], message: "Informe a cidade" });
});

export type StoreSettingsInput = z.infer<typeof storeSettingsSchema>;
