import { adminDbController } from "../../database/Controller/AdminDbController.js";
import { uploadToS3 } from "../../utils/s3/s3Upload.js";
import { sendInvoiceViaWhatsApp } from "../../utils/invoiceWhatsapp.js";
import generateInvoicePDF from "../../utils/generateInvoicePDF.js";

/**
 * One partner's daily invoice: details -> PDF -> upload -> WhatsApp.
 * This is the body that used to sit inside the cron loop. Shared by the inline cron
 * (QUEUE_MODE=inline) and the queue worker (QUEUE_MODE=queue).
 *
 * @returns {Promise<{sent: boolean}>}  sent=false when WhatsApp skipped the partner
 */
export async function sendPartnerInvoice({ partner_id, date }) {
    const invoice = await adminDbController.app.getInvoiceDetailsForPartner({ partner_id, date });
    const pdfBuffer = await generateInvoicePDF(invoice);

    const uploaded = await uploadToS3(
        {
            originalname: `invoice-${partner_id}-${date}.pdf`,
            mimetype: "application/pdf",
            buffer: pdfBuffer,
        },
        "invoices"
    );

    const result = await sendInvoiceViaWhatsApp({
        partner: invoice.partner,
        pdfUrl: uploaded.url,
        invoiceDate: date,
        payoutAmount: invoice.total_amount,
    });
    return { sent: !result?.skipped };
}
