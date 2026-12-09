export type WhatsAppButton = { id: string; label: string };

/** Envio recusado pelo WhatsApp, com o motivo já em português para mostrar no painel. */
export class WhatsAppSendError extends Error {}

/** Cada envio devolve o id da mensagem no WhatsApp (quando o provedor informa), para acompanhar a entrega. */
export interface WhatsAppProvider {
  sendText(to: string, text: string): Promise<string | void>;
  sendButtons(to: string, text: string, buttons: WhatsAppButton[]): Promise<string | void>;
  sendImage(to: string, imageUrl: string, caption?: string): Promise<string | void>;
}
