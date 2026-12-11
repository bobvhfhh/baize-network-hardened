export const maxKvValueBytes = 5 * 1024 * 1024;
// JSON may escape each value byte to six ASCII bytes; reserve envelope space for the account ID and Key.
export const maxKvJsonBodyBytes = 6 * maxKvValueBytes + 32 * 1024;
