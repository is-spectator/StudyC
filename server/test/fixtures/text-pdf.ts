export function textPdf(pages: string[]): Uint8Array {
  const fontId = 3 + pages.length * 2,
    kids: string[] = [],
    objects: string[] = [];
  pages.forEach((text, index) => {
    const pageId = 3 + index * 2,
      contentId = pageId + 1,
      stream = `BT /F1 18 Tf 36 90 Td (${text}) Tj ET`;
    kids.push(`${pageId} 0 R`);
    objects.push(
      `${pageId} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents ${contentId} 0 R/Resources<</Font<</F1 ${fontId} 0 R>>>>>>endobj`,
      `${contentId} 0 obj<</Length ${stream.length}>>stream\n${stream}\nendstream\nendobj`,
    );
  });
  return new TextEncoder().encode(
    [
      "%PDF-1.4",
      "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
      `2 0 obj<</Type/Pages/Count ${pages.length}/Kids[${kids.join(" ")}]>>endobj`,
      ...objects,
      `${fontId} 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj`,
      "trailer<</Root 1 0 R>>",
      "%%EOF",
    ].join("\n"),
  );
}
