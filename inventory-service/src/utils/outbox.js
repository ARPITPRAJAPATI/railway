const prisma = require('../config/prisma');
const logger = require('../config/logger');
const inventoryProducer = require('../kafka/producer/inventory.producer');

let relayTimer = null;
let isFlushing = false;

async function enqueue(tx, { topic, key, payload }) {
    return tx.outboxEvent.create({
        data: {
            topic,
            eventKey: key || topic,
            payload,
        },
    });
}

async function flushOutbox() {
    if (isFlushing) return;
    isFlushing = true;

    try {
        const events = await prisma.outboxEvent.findMany({
            where: {
                publishedAt: null,
                nextAttemptAt: { lte: new Date() },
            },
            orderBy: { createdAt: 'asc' },
            take: 25,
        });

        for (const ev of events) {
            try {
                await inventoryProducer.sendMessage(ev.topic, ev.eventKey, ev.payload);
                await prisma.outboxEvent.update({
                    where: { id: ev.id },
                    data: { publishedAt: new Date(), lastError: null },
                });
            } catch (err) {
                const nextAttempts = ev.attempts + 1;
                const backoffMs = Math.min(30000, 1000 * Math.pow(2, nextAttempts));
                await prisma.outboxEvent.update({
                    where: { id: ev.id },
                    data: {
                        attempts: nextAttempts,
                        nextAttemptAt: new Date(Date.now() + backoffMs),
                        lastError: err.message,
                    },
                });
                logger.error(`Outbox publish failed for ${ev.topic} (${ev.id})`, { error: err.message });
            }
        }
    } catch (err) {
        logger.error('Outbox flush error', { error: err.message });
    } finally {
        isFlushing = false;
    }
}

function startRelay(intervalMs = 2000) {
    flushOutbox();
    relayTimer = setInterval(flushOutbox, intervalMs);
    logger.info(`Inventory outbox relay started (interval: ${intervalMs}ms)`);
}

function stopRelay() {
    if (relayTimer) {
        clearInterval(relayTimer);
        relayTimer = null;
        logger.info('Inventory outbox relay stopped');
    }
}

module.exports = { enqueue, flushOutbox, startRelay, stopRelay };
