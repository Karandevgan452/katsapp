import { Dexie } from "dexie";
export class KatsappLocalDb extends Dexie {
    conversations;
    messages;
    outbox;
    contacts;
    syncState;
    constructor(name = "katsapp_local_db") {
        super(name);
        this.version(1).stores({
            conversations: "id, lastMessageAt, type",
            messages: "id, [convId+id], convId, senderId, status, createdAt",
            outbox: "clientMessageId, conversationId, createdAt",
            contacts: "contactUserId, isBlocked",
            syncState: "key"
        });
    }
}
export function createLocalDb(name) {
    return new KatsappLocalDb(name);
}
//# sourceMappingURL=schema.js.map