import crypto from 'crypto';
import admin, { PRICE_PAISE, rzpAuth } from './_firebase.js';

export const config = { api: { bodyParser: false } };
const DAYS_30 = 30 * 24 * 60 * 60 * 1000;

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);

    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) return res.status(500).json({ error: 'Webhook secret missing' });
    const expected = Buffer.from(crypto.createHmac('sha256', secret).update(raw).digest('hex'));
    const got = Buffer.from(String(req.headers['x-razorpay-signature'] || ''));
    if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected))
      return res.status(400).json({ error: 'Invalid Signature' });

    const body = JSON.parse(raw.toString('utf8'));
    if (body.event !== 'payment.captured') return res.status(200).json({ status: 'IGNORED' });

    const payment = body.payload?.payment?.entity;
    if (!payment || payment.currency !== 'INR')
      return res.status(200).json({ status: 'IGNORED' });

    // Website payment: userId hamare server ke banaye order se
    let notes = null;
    if (payment.order_id) {
      const r = await fetch(`https://api.razorpay.com/v1/orders/${payment.order_id}`,
        { headers: { Authorization: rzpAuth() } });
      if (r.ok) {
        const order = await r.json();
        if (order.notes?.product === 'lumixa_vip' && payment.amount >= PRICE_PAISE)
          notes = order.notes;
      } else console.error('Order fetch failed:', r.status);
    }
    // Purana app payment: ₹49 ya zyada, userId payment notes mein
    if (!notes && payment.amount >= 4900) {
      const n = payment.notes || {};
      const userId = n.userId || n.buyerUid;
      if (userId) notes = { userId, userEmail: n.userEmail || payment.email || 'N/A', deviceId: n.deviceId };
    }
    if (!notes?.userId) return res.status(200).json({ status: 'IGNORED' });

    const db = admin.firestore();
    const payRef = db.collection('payments').doc(payment.id);
    const userRef = db.collection('users').doc(notes.userId);

    await db.runTransaction(async t => {
      const [pay, user] = await t.getAll(payRef, userRef);
      if (pay.exists) return;
      const now = Date.now();
      const expiresAt = Math.max(now, user.data()?.proExpiryTimestamp || 0) + DAYS_30;
      t.set(userRef, {
        uid: notes.userId, userId: notes.userId, email: notes.userEmail || 'N/A',
        ...(notes.deviceId && { deviceId: notes.deviceId }),
        isPro: true, proExpiryTimestamp: expiresAt, premiumExpiresAt: expiresAt,
        planType: 'PRO_MONTHLY', premiumStartedAt: now, paymentStatus: 'SUCCESS',
        lastPaymentId: payment.id, lastPaymentAmount: payment.amount / 100,
        lastUpdated: now, hasPaidBefore: true,
        totalPaidCount: admin.firestore.FieldValue.increment(1)
      }, { merge: true });
      t.set(payRef, {
        paymentId: payment.id, userId: notes.userId, userEmail: notes.userEmail || 'N/A',
        deviceId: notes.deviceId || 'UNKNOWN_DEVICE', provider: 'RAZORPAY_WEBHOOK',
        isFirstPaidPayment: user.data()?.hasPaidBefore !== true,
        amountRupees: payment.amount / 100, status: 'SUCCESS',
        createdAtTimestamp: now, expiresAtTimestamp: expiresAt
      });
    });
    return res.status(200).json({ status: 'SUCCESS' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Processing failed' });
  }
}
