export type CapacityInputs = {
  dau: number;
  requestsPerUser: number;
  readRatio: number;
  payloadKb: number;
  retentionDays: number;
  peakFactor: number;
};

export type CapacityStep = {
  label: string;
  expression: string;
  value: string;
};

export type CapacityResult = {
  totalRequests: number;
  readsPerDay: number;
  writesPerDay: number;
  averageQps: number;
  peakQps: number;
  readQps: number;
  writeQps: number;
  averageBandwidthBytes: number;
  peakBandwidthBytes: number;
  dailyDataBytes: number;
  storageBytes: number;
  steps: CapacityStep[];
};

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(
    value,
  );
}

function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  if (bytes <= 0) return "0 B";
  const index = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  return `${formatNumber(bytes / 1024 ** index)} ${units[index]}`;
}

export function calculateCapacity(
  inputs: CapacityInputs,
): CapacityResult | null {
  const values = Object.values(inputs);
  if (values.some((value) => !Number.isFinite(value) || value < 0)) return null;
  if (inputs.dau <= 0 || inputs.requestsPerUser <= 0) return null;
  if (inputs.readRatio > 100 || inputs.peakFactor <= 0) return null;

  const secondsPerDay = 86_400;
  const bytesPerKb = 1_024;
  const totalRequests = inputs.dau * inputs.requestsPerUser;
  const readsPerDay = totalRequests * (inputs.readRatio / 100);
  const writesPerDay = totalRequests - readsPerDay;
  const averageQps = totalRequests / secondsPerDay;
  const peakQps = averageQps * inputs.peakFactor;
  const readQps = readsPerDay / secondsPerDay;
  const writeQps = writesPerDay / secondsPerDay;
  const payloadBytes = inputs.payloadKb * bytesPerKb;
  const averageBandwidthBytes = averageQps * payloadBytes;
  const peakBandwidthBytes = peakQps * payloadBytes;
  const dailyDataBytes = totalRequests * payloadBytes;
  const storageBytes = dailyDataBytes * inputs.retentionDays;

  return {
    totalRequests,
    readsPerDay,
    writesPerDay,
    averageQps,
    peakQps,
    readQps,
    writeQps,
    averageBandwidthBytes,
    peakBandwidthBytes,
    dailyDataBytes,
    storageBytes,
    steps: [
      {
        label: "Total requests per day",
        expression: `${formatNumber(inputs.dau)} DAU × ${formatNumber(inputs.requestsPerUser)} requests/user/day`,
        value: `${formatNumber(totalRequests)} requests/day`,
      },
      {
        label: "Read / write split",
        expression: `${formatNumber(totalRequests)} × ${formatNumber(inputs.readRatio)}% reads; remainder writes`,
        value: `${formatNumber(readsPerDay)} reads · ${formatNumber(writesPerDay)} writes per day`,
      },
      {
        label: "Average QPS",
        expression: `${formatNumber(totalRequests)} ÷ 86,400 seconds`,
        value: `${formatNumber(averageQps)} requests/s`,
      },
      {
        label: "Peak QPS",
        expression: `${formatNumber(averageQps)} × ${formatNumber(inputs.peakFactor)} peak factor`,
        value: `${formatNumber(peakQps)} requests/s`,
      },
      {
        label: "Peak read / write QPS",
        expression: `${formatNumber(peakQps)} split by ${formatNumber(inputs.readRatio)}% reads`,
        value: `${formatNumber(peakQps * (inputs.readRatio / 100))} reads/s · ${formatNumber(peakQps * (1 - inputs.readRatio / 100))} writes/s`,
      },
      {
        label: "Average bandwidth",
        expression: `${formatNumber(averageQps)} requests/s × ${formatNumber(inputs.payloadKb)} KB`,
        value: `${formatBytes(averageBandwidthBytes)}/s`,
      },
      {
        label: "Peak bandwidth",
        expression: `${formatNumber(peakQps)} requests/s × ${formatNumber(inputs.payloadKb)} KB`,
        value: `${formatBytes(peakBandwidthBytes)}/s`,
      },
      {
        label: "Daily data written",
        expression: `${formatNumber(totalRequests)} requests × ${formatNumber(inputs.payloadKb)} KB`,
        value: `${formatBytes(dailyDataBytes)}/day`,
      },
      {
        label: "Retention storage",
        expression: `${formatBytes(dailyDataBytes)}/day × ${formatNumber(inputs.retentionDays)} days`,
        value: `${formatBytes(storageBytes)}`,
      },
    ],
  };
}
