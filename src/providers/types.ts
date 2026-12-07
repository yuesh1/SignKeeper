export type ProviderId = 'aliyun' | 'tencent' | 'huawei' | 'demo';

export type AuditStatus = 'APPROVED' | 'PENDING' | 'REJECTED' | 'CANCELLED' | 'UNKNOWN';

export interface ProviderCredentials {
  accessKeyId: string;
  accessKeySecret: string;
  region?: string;
  endpoint?: string;
  extra?: Record<string, string>;
}

export interface RemoteSign {
  signName: string;
  auditStatus: AuditStatus;
  rawStatus: string;
  businessType: string;
  createdAt?: string;
  rejectReason?: string;
}

export interface RemoteTemplate {
  templateCode: string;
  templateName: string;
  templateContent: string;
  templateType: string;
  auditStatus: AuditStatus;
  rawStatus: string;
  associatedSignName?: string;
  variables: string[];
  variableRules?: Record<string, string>;
  createdAt?: string;
}

export interface SendSmsRequest {
  phoneNumber: string;
  signName: string;
  templateCode: string;
  templateParams?: Record<string, string>;
}

export interface SendSmsResult {
  success: boolean;
  /**
   * Whether this call counts as a valid keep-alive action on the cloud platform.
   * Per Aliyun policy, once a send request is accepted/processed for the sign,
   * even carrier delivery failures reset the 180-day inactivity clock,
   * whereas auth/invalid-param rejections do NOT count.
   */
  countsAsKeepAlive: boolean;
  code: string;
  message: string;
  requestId?: string;
  bizId?: string;
  durationMs: number;
  simulated?: boolean;
}

export type DeliveryReceiptStatus = 'pending' | 'delivered' | 'failed' | 'unknown';

export interface QueryReceiptRequest {
  phoneNumber: string;
  bizId: string;
  /** Send date in China Standard Time (yyyyMMdd), e.g. 20261205 */
  sendDate: string;
}

export interface DeliveryReceiptResult {
  ok: boolean;
  status: DeliveryReceiptStatus;
  errCode?: string;
  message: string;
  sendDate?: string;
  receiveDate?: string;
  content?: string;
  requestId?: string;
}

export interface SignActivityResult {
  ok: boolean;
  /** Most recent date (ISO timestamp) with non-zero SMS activity on cloud platform */
  lastSendAt?: string;
  /** Date label yyyy-MM-dd */
  lastSendDateLabel?: string;
  /** Total SMS sent during lookback window */
  totalSentCount: number;
  permissionDenied?: boolean;
  message?: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  signCount?: number;
  templateCount?: number;
}

export interface ProviderMetadata {
  id: ProviderId;
  name: string;
  description: string;
  implemented: boolean;
  freezeWindowDays: number;
  recommendedCycleDays: number;
  credentialFields: Array<{
    key: 'accessKeyId' | 'accessKeySecret' | 'region';
    label: string;
    placeholder: string;
    secret?: boolean;
    required: boolean;
    defaultValue?: string;
  }>;
  docsUrl: string;
}

export interface SmsProvider {
  readonly meta: ProviderMetadata;
  testConnection(credentials: ProviderCredentials): Promise<ConnectionTestResult>;
  listSigns(credentials: ProviderCredentials): Promise<RemoteSign[]>;
  listTemplates(credentials: ProviderCredentials): Promise<RemoteTemplate[]>;
  sendSms(credentials: ProviderCredentials, request: SendSmsRequest): Promise<SendSmsResult>;
  queryDeliveryReceipt?(
    credentials: ProviderCredentials,
    request: QueryReceiptRequest
  ): Promise<DeliveryReceiptResult>;
  querySignRecentActivity?(
    credentials: ProviderCredentials,
    signName: string,
    lookbackDays?: number
  ): Promise<SignActivityResult>;
}
