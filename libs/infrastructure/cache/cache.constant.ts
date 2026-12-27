/**
 * DI Token đại diện cho kết nối `Redis` gốc (`ioredis`).
 */
export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

/**
 * Thời gian sống mặc định của một bản ghi Cache (5 phút = 300 giây).
 */
export const DEFAULT_CACHE_TTL_SECONDS = 300;

/**
 * Tỷ lệ lệch pha ngẫu nhiên mặc định (±10%) để chống hiện tượng Cache Avalanche.
 */
export const DEFAULT_CACHE_JITTER_RATIO = 0.1;
