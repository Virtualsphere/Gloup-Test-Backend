/**
 * Bill lines for the user app, derived from the columns as the admin panel, invoices and
 * partner app read them: `discounted_amount` = price after the coupon (ex-GST) and `gst` =
 * a percentage (very old rows hold GST in rupees). Keeping the stored meaning stable lets
 * every app version stay correct; the new user app shows these derived values.
 */
const round2 = (n) => Math.round(n * 100) / 100;

export function deriveBillLines({ discounted_amount, is_discounted, gst }, items = []) {
    const itemsTotal = items.reduce((sum, i) => sum + (Number(i.amount) || 0), 0);
    const afterCoupon = Number(discounted_amount) || 0;
    const taxable = afterCoupon > 0 ? afterCoupon : itemsTotal;
    const gstRaw = Number(gst) || 0;
    return {
        coupon_discount: is_discounted ? Math.max(0, round2(itemsTotal - taxable)) : 0,
        gst_amount: gstRaw > 0 && gstRaw <= 28 ? round2((taxable * gstRaw) / 100) : round2(gstRaw),
    };
}
