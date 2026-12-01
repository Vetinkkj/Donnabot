import { z } from "zod";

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
  defaultMinStock: z.coerce.number().int().min(0, "Estoque mínimo não pode ser negativo"),
  // O formulário manda "true"/"false"; opcional para chamadas antigas não apagarem a escolha.
  showStockQuantity: z
    .union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")])
    .optional(),
});

export type StoreSettingsInput = z.infer<typeof storeSettingsSchema>;
