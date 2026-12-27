/**
 * DI Token đại diện cho đối tượng Hồ kết nối `pg.Pool`.
 */
export const PG_POOL = Symbol('PG_POOL');

/**
 * Khóa Symbol lưu phiên Transaction đang mở trong CLS của từng Request / Worker Job.
 */
export const DATABASE_TX_CLS_KEY = Symbol('DATABASE_TX_CLS_KEY');
