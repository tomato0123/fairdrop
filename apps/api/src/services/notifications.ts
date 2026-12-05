import crypto from 'node:crypto';

export interface NotificationRecord {
  id: string;
  userId: string;
  type: string;
  title: string;
  body: string;
  isRead: boolean;
  createdAt: string;
}

export class NotificationService {
  private items: NotificationRecord[] = [];

  push(params: { userId: string; type: string; title: string; body: string }): NotificationRecord {
    const rec: NotificationRecord = {
      id: crypto.randomUUID(),
      userId: params.userId,
      type: params.type,
      title: params.title,
      body: params.body,
      isRead: false,
      createdAt: new Date().toISOString(),
    };
    this.items.push(rec);
    return rec;
  }

  listByUser(userId: string): NotificationRecord[] {
    return this.items.filter((n) => n.userId === userId).reverse();
  }

  markRead(id: string, userId: string): boolean {
    const found = this.items.find((n) => n.id === id && n.userId === userId);
    if (!found) return false;
    found.isRead = true;
    return true;
  }

  markAllRead(userId: string): number {
    let count = 0;
    for (const n of this.items) {
      if (n.userId === userId && !n.isRead) {
        n.isRead = true;
        count++;
      }
    }
    return count;
  }
}
