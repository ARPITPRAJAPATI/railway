const prisma = require('../config/prisma');
const { ConflictError } = require('./error');

async function withIdempotency(idempotencyKey, fn) {
    if (!idempotencyKey) {
        return fn(null);
    }

    const existing = await prisma.idempotencyRecord.findUnique({
        where: { eventKey: idempotencyKey },
    });

    if (existing && existing.response !== null && existing.response !== undefined) {
        return existing.response;
    }

    try {
        return await fn(idempotencyKey);
    } catch (error) {
        if (error.code === 'P2002') {
            const winner = await prisma.idempotencyRecord.findUnique({
                where: { eventKey: idempotencyKey },
            });
            if (winner && winner.response !== null && winner.response !== undefined) {
                return winner.response;
            }
            throw new ConflictError('Duplicate request in progress');
        }
        throw error;
    }
}

async function recordIdempotency(tx, eventKey, response) {
    if (!eventKey) return;
    await tx.idempotencyRecord.create({
        data: {
            eventKey,
            response,
        },
    });
}

module.exports = { withIdempotency, recordIdempotency };
