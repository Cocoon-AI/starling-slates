// Starling imports nodes from a parsed template into an existing frame. A
// normal page navigation has different script and custom-element lifecycles.
export function mountDesign(source) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(source, "text/html");
  const styles = Array.from(doc.head.querySelectorAll("style"), el => el.outerHTML).join("");
  const fragment = parser.parseFromString("<body><template>" + styles + doc.body.innerHTML +
    "</template></body>", "text/html").body.firstElementChild.content;
  const root = document.getElementById("__cf_root");
  for (const attr of doc.body.attributes) document.body.setAttribute(attr.name, attr.value);
  for (const node of fragment.childNodes) root.append(document.importNode(node, true));
  window.dispatchEvent(new CustomEvent("slate:content", { detail: { first: true } }));
}
