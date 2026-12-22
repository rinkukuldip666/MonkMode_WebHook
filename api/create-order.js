import admin, { PRICE_PAISE, rzpAuth } from './_firebase.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });
  let user;
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    user = await admin.auth().verifyIdToken(token);
  } catch {
    return res.status(401).json({ error: 'Login karein' });
  }
  const r = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { Authorization: rzpAuth(), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: PRICE_PAISE, currency: 'INR', payment_capture: 1,
      notes: { userId: user.uid, userEmail: user.email || '', product: 'lumixa_vip' }
    })
  });
  const order = await r.json();
  if (!r.ok) return res.status(502).json({ error: order.error?.description || 'Order failed' });
  res.status(200).json({ orderId: order.id, amount: order.amount, key: process.env.RAZORPAY_KEY_ID });
}
