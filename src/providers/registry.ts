import { AliyunSmsProvider } from './aliyun.js';
import { DemoSmsProvider } from './demo.js';
import { HuaweiSmsProvider } from './huawei.js';
import { TencentSmsProvider } from './tencent.js';
import type { ProviderId, ProviderMetadata, SmsProvider } from './types.js';

export class ProviderRegistry {
  private readonly providers = new Map<ProviderId, SmsProvider>();

  constructor(customProviders?: SmsProvider[]) {
    const defaults: SmsProvider[] = customProviders ?? [
      new AliyunSmsProvider(),
      new TencentSmsProvider(),
      new HuaweiSmsProvider(),
      new DemoSmsProvider(),
    ];

    for (const provider of defaults) {
      this.providers.set(provider.meta.id, provider);
    }
  }

  get(id: ProviderId): SmsProvider {
    const provider = this.providers.get(id);
    if (!provider) {
      throw new Error(`Unsupported SMS provider: ${id}`);
    }
    return provider;
  }

  listMeta(): ProviderMetadata[] {
    return Array.from(this.providers.values()).map((p) => p.meta);
  }
}
