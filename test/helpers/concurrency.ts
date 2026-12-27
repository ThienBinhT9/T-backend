export interface ConcurrencyResult<TResult> {
  readonly total: number;
  readonly fulfilled: TResult[];
  readonly rejected: unknown[];
}

/**
 * Kích hoạt đồng thời `concurrency` tác vụ bất đồng bộ tại cùng một thời điểm
 * để kiểm thử khả năng chống Race Condition (đăng ký trùng, trừ tồn kho/số dư, giới hạn voucher).
 */
export async function runConcurrent<TResult>(
  concurrency: number,
  taskFactory: (index: number) => Promise<TResult>,
): Promise<ConcurrencyResult<TResult>> {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`concurrency phải là số nguyên dương >= 1 (nhận được: ${concurrency})`);
  }

  // Mở chốt đồng loạt tại cùng một microtask tick để tối đa hóa độ tranh chấp đồng thời
  let releaseBarrier!: () => void;
  const startBarrier = new Promise<void>((resolve) => {
    releaseBarrier = resolve;
  });

  const tasks = Array.from({ length: concurrency }, async (_, index) => {
    await startBarrier;
    return taskFactory(index);
  });

  releaseBarrier();

  const outcomes = await Promise.allSettled(tasks);

  const fulfilled: TResult[] = [];
  const rejected: unknown[] = [];

  for (const outcome of outcomes) {
    if (outcome.status === 'fulfilled') {
      fulfilled.push(outcome.value);
    } else {
      rejected.push(outcome.reason);
    }
  }

  return {
    total: concurrency,
    fulfilled,
    rejected,
  };
}

/**
 * Gom thống kê số lượng HTTP response theo từng mã HTTP status (VD: `{ 201: 1, 409: 9 }`).
 */
export function countByStatus(
  responses: ReadonlyArray<{ status: number }>,
): Record<number, number> {
  const counts: Record<number, number> = {};

  for (const response of responses) {
    counts[response.status] = (counts[response.status] ?? 0) + 1;
  }

  return counts;
}
