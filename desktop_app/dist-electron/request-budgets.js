/** Service calls remain bounded. IPC includes session renewal, transaction
 * statements and scheduling/readback before the main process acknowledges.
 * An expired acknowledgement is an unknown result, never permission to repeat.
 */
export const requestBudgets = Object.freeze({
    online: 30_000,
    xinlan: 120_000,
    businessAck: 305_000,
    xinlanAck: 185_000,
});
