/**
 * Safe DOM-based QR Label Printer
 * Avoids HTML string interpolation / document.write injection sinks (CWE-79).
 */

export function printQrLabel(params: {
  dataUrl: string;
  itemName: string;
  itemCode?: string;
}): boolean {
  const { dataUrl, itemName, itemCode } = params;
  if (!dataUrl || !dataUrl.startsWith("data:image/")) {
    return false;
  }

  const printWindow = window.open("", "_blank");
  if (!printWindow || !printWindow.document) {
    return false;
  }
  try {
    printWindow.opener = null;
  } catch {
    // Ignore read-only opener environments
  }

  const doc = printWindow.document;
  doc.title = `QR Code - ${itemName}`;

  let body = doc.body;
  if (!body) {
    body = doc.createElement("body");
    (doc.documentElement || doc).appendChild(body);
  }
  while (body.firstChild) {
    body.removeChild(body.firstChild);
  }
  body.style.display = "flex";
  body.style.flexDirection = "column";
  body.style.alignItems = "center";
  body.style.justifyContent = "center";
  body.style.minHeight = "100vh";
  body.style.margin = "0";
  body.style.fontFamily = "system-ui, -apple-system, sans-serif";

  const card = doc.createElement("div");
  card.style.padding = "28px";
  card.style.border = "2px solid #e2e8f0";
  card.style.borderRadius = "14px";
  card.style.textAlign = "center";

  const img = doc.createElement("img");
  img.src = dataUrl;
  img.alt = "QR Code";
  img.style.width = "200px";
  img.style.height = "200px";
  card.appendChild(img);

  if (itemCode) {
    const codeEl = doc.createElement("p");
    codeEl.textContent = itemCode;
    codeEl.style.margin = "12px 0 4px";
    codeEl.style.fontFamily = "monospace";
    codeEl.style.fontSize = "13px";
    codeEl.style.color = "#475569";
    card.appendChild(codeEl);
  }

  const nameEl = doc.createElement("p");
  nameEl.textContent = itemName || "Item";
  nameEl.style.margin = "6px 0 0";
  nameEl.style.fontSize = "17px";
  nameEl.style.fontWeight = "600";
  nameEl.style.color = "#0f172a";
  card.appendChild(nameEl);

  body.appendChild(card);

  printWindow.focus();
  printWindow.print();
  return true;
}

/**
 * Validates external image/document preview URLs before opening or embedding.
 */
export function isSafeHttpUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Prevents Open Redirect vulnerabilities by allowing only internal single-slash paths.
 */
export function getSafeRedirectPath(
  candidate: string | null | undefined,
  fallback = "/dashboard",
): string {
  if (!candidate || typeof candidate !== "string") return fallback;
  const trimmed = candidate.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.includes("\\")) {
    return trimmed;
  }
  return fallback;
}
