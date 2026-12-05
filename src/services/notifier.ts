import crypto from 'node:crypto';
import type { SignKeeperRepository, WebhookRecord } from '../db/repository.js';
import type { FetchLike } from '../providers/aliyun.js';

export type NotificationEvent = 'success' | 'failure' | 'warning' | 'test';

export interface NotificationPayload {
  event: NotificationEvent;
  title: string;
  summary: string;
  details: Array<{ label: string; value: string }>;
  timestamp?: string;
}

export interface WebhookDispatchResult {
  webhookId: number;
  webhookName: string;
  ok: boolean;
  message: string;
}

/**
 * Formats and dispatches notifications to DingTalk, Feishu/Lark, WeCom, or Custom Webhooks.
 */
export class WebhookNotifier {
  private readonly fetchImpl: FetchLike;

  constructor(
    private readonly repo: SignKeeperRepository,
    fetchImpl: FetchLike = fetch
  ) {
    this.fetchImpl = fetchImpl;
  }

  async dispatch(payload: NotificationPayload): Promise<WebhookDispatchResult[]> {
    const webhooks = this.repo.listWebhooks(true) as WebhookRecord[];
    const targets = webhooks.filter((wh) => {
      if (!wh.enabled) return false;
      if (payload.event === 'test') return true;
      if (payload.event === 'success') return wh.notifyOnSuccess;
      if (payload.event === 'failure') return wh.notifyOnFailure;
      if (payload.event === 'warning') return wh.notifyOnWarning;
      return false;
    });

    const results: WebhookDispatchResult[] = [];
    for (const wh of targets) {
      const res = await this.sendToWebhook(wh, payload);
      results.push(res);
    }
    return results;
  }

  async sendToWebhook(webhook: WebhookRecord, payload: NotificationPayload): Promise<WebhookDispatchResult> {
    try {
      const { url, body } = buildWebhookRequest(webhook, payload);
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'User-Agent': 'SignKeeper/1.0.0',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });

      const text = await response.text();
      let ok = response.ok;
      let message = `HTTP ${response.status}`;

      // Check platform-specific error codes inside HTTP 200 JSON responses
      try {
        const json = JSON.parse(text) as Record<string, unknown>;
        if (typeof json.errcode === 'number' && json.errcode !== 0) {
          ok = false;
          message = `${json.errcode}: ${String(json.errmsg || 'Webhook error')}`;
        } else if (typeof json.code === 'number' && json.code !== 0) {
          ok = false;
          message = `${json.code}: ${String(json.msg || 'Webhook error')}`;
        } else if (ok) {
          message = '发送成功';
        }
      } catch {
        if (!ok) {
          message = `HTTP ${response.status}: ${text.slice(0, 160)}`;
        }
      }

      this.repo.updateWebhookStatus(webhook.id, ok ? 'ok' : `error: ${message}`);
      return {
        webhookId: webhook.id,
        webhookName: webhook.name,
        ok,
        message,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : '发送失败';
      this.repo.updateWebhookStatus(webhook.id, `error: ${msg}`);
      return {
        webhookId: webhook.id,
        webhookName: webhook.name,
        ok: false,
        message: msg,
      };
    }
  }
}

export function buildWebhookRequest(
  webhook: Pick<WebhookRecord, 'type' | 'url' | 'secret'>,
  payload: NotificationPayload,
  nowMs: number = Date.now()
): { url: string; body: Record<string, unknown> } {
  const timestamp = payload.timestamp ?? new Date(nowMs).toISOString();
  const lines = [
    `**${payload.title}**`,
    '',
    payload.summary,
    '',
    ...payload.details.map((d) => `- **${d.label}**: ${d.value}`),
    '',
    `> 时间: ${timestamp} | SignKeeper`,
  ];
  const markdownText = lines.join('\n');

  switch (webhook.type) {
    case 'dingtalk': {
      let url = webhook.url;
      if (webhook.secret) {
        const stringToSign = `${nowMs}\n${webhook.secret}`;
        const sign = crypto
          .createHmac('sha256', webhook.secret)
          .update(stringToSign, 'utf8')
          .digest('base64');
        const sep = url.includes('?') ? '&' : '?';
        url = `${url}${sep}timestamp=${nowMs}&sign=${encodeURIComponent(sign)}`;
      }
      return {
        url,
        body: {
          msgtype: 'markdown',
          markdown: {
            title: payload.title,
            text: `### ${payload.title}\n\n${payload.summary}\n\n${payload.details
              .map((d) => `- **${d.label}**：${d.value}`)
              .join('\n')}\n\n> SignKeeper · ${timestamp}`,
          },
        },
      };
    }

    case 'feishu': {
      const body: Record<string, unknown> = {
        msg_type: 'interactive',
        card: {
          header: {
            title: { tag: 'plain_text', content: payload.title },
            template:
              payload.event === 'failure'
                ? 'red'
                : payload.event === 'warning'
                  ? 'orange'
                  : 'turquoise',
          },
          elements: [
            {
              tag: 'markdown',
              content: `${payload.summary}\n\n${payload.details
                .map((d) => `**${d.label}**：${d.value}`)
                .join('\n')}`,
            },
            {
              tag: 'note',
              elements: [{ tag: 'plain_text', content: `SignKeeper · ${timestamp}` }],
            },
          ],
        },
      };
      if (webhook.secret) {
        const sec = Math.floor(nowMs / 1000);
        const stringToSign = `${sec}\n${webhook.secret}`;
        body.timestamp = String(sec);
        body.sign = crypto.createHmac('sha256', stringToSign).update('').digest('base64');
      }
      return { url: webhook.url, body };
    }

    case 'wecom': {
      return {
        url: webhook.url,
        body: {
          msgtype: 'markdown',
          markdown: {
            content: markdownText,
          },
        },
      };
    }

    case 'custom':
    default: {
      return {
        url: webhook.url,
        body: {
          source: 'SignKeeper',
          event: payload.event,
          title: payload.title,
          summary: payload.summary,
          details: Object.fromEntries(payload.details.map((d) => [d.label, d.value])),
          timestamp,
        },
      };
    }
  }
}
