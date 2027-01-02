// Shared mailboxes most organizations want on a domain. postmaster@ and abuse@ are expected by
// other mail servers (RFC 2142), and the domain's DMARC/TLS reports go to postmaster@.
export const RECOMMENDED_MAILBOXES = [
  { local: "info", es: "Información", en: "Information" },
  { local: "soporte", es: "Soporte", en: "Support" },
  { local: "ventas", es: "Ventas", en: "Sales" },
  { local: "facturacion", es: "Facturación", en: "Billing" },
  { local: "postmaster", es: "Postmaster", en: "Postmaster" },
  { local: "abuse", es: "Abuso", en: "Abuse" },
] as const;
