import { NextRequest, NextResponse } from "next/server";
import { getAdminStoreId } from "@/lib/current-store";
import { deleteConversation, getConversationById } from "@/services/conversation";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const storeId = await getAdminStoreId();

    const conversation = await getConversationById(storeId, id);
    if (!conversation) return NextResponse.json({ error: "Conversa não encontrada" }, { status: 404 });

    return NextResponse.json({
      data: {
        id: conversation.id,
        status: conversation.status,
        customer: {
          id: conversation.customer.id,
          name: conversation.customer.name,
          whatsappPhone: conversation.customer.whatsappPhone,
        },
        assignedUser: conversation.assignedUser
          ? { id: conversation.assignedUser.id, name: conversation.assignedUser.name }
          : null,
        messages: conversation.messages.map((message) => ({
          id: message.id,
          direction: message.direction,
          content: message.content,
          messageType: message.messageType,
          createdAt: message.createdAt,
          deliveryStatus: message.deliveryStatus,
          deliveryError: message.deliveryError,
        })),
      },
    });
  } catch (error) {
    console.error("[GET /api/admin/conversations/:id]", error);
    return NextResponse.json({ error: "Erro ao buscar conversa" }, { status: 500 });
  }
}

/** Apaga a conversa e as mensagens (cliente e pedidos continuam). */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const storeId = await getAdminStoreId();
    const deleted = await deleteConversation(storeId, id);
    if (!deleted) return NextResponse.json({ error: "Conversa não encontrada" }, { status: 404 });
    return NextResponse.json({ data: true });
  } catch (error) {
    console.error("[DELETE /api/admin/conversations/:id]", error);
    return NextResponse.json({ error: "Erro ao apagar conversa" }, { status: 500 });
  }
}
