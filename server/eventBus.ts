import type { Response } from 'express';

export interface SseEvent {
  type:
    | 'state_sync'
    | 'message_created'
    | 'message_updated'
    | 'message_deleted'
    | 'character_updated'
    | 'quota_updated'
    | 'voice_updated'
    | 'minecraft_event'
    | 'notice';
  payload: unknown;
}

class EventBus {
  private clients = new Set<Response>();

  addClient(res: Response): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    this.clients.add(res);

    const keepAlive = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': ping\n\n');
      }
    }, 20000);

    res.on('close', () => {
      clearInterval(keepAlive);
      this.clients.delete(res);
    });
  }

  emit(event: SseEvent): void {
    const serialized = `event: ${event.type}\ndata: ${JSON.stringify(event.payload)}\n\n`;
    for (const client of this.clients) {
      if (!client.writableEnded) {
        client.write(serialized);
      }
    }
  }
}

export const eventBus = new EventBus();
