import { defaultPhotos } from "./default-photos.js?v=20261225b";
import { boardId, firebaseConfig } from "./firebase-config.js";
import { people } from "./people.js?v=20261225b";

let collection;
let deleteDoc;
let doc;
let getDoc;
let getFirestore;
let onSnapshot;
let runTransaction;
let serverTimestamp;
let setDoc;
let initializeApp;
let getAuth;
let signInAnonymously;

const status = document.getElementById("save-status");
const today = document.getElementById("today");
const dailyText = document.getElementById("daily-text");
const timers = new Map();
const bindings = new Map();
const lastSeenValue = new Map();
const remoteReady = new Set();
let writeRemote = null;
let saveSharedImage = null;
let deleteSharedImage = null;
let startFinanceSalesSync = null;
let startDurableNotesSync = null;
const durableStores = {
  people: {
    key: "nap-people-notes",
    ids: ["1", "3", "4", "5", "6", "7"],
    records: {},
    editors: {}
  },
  projects: {
    key: "nap-project-notes",
    ids: ["p1", "p2", "p3", "p4", "p5", "p6"],
    records: {},
    editors: {}
  }
};
let durableDb = null;
let durableUid = "";
const durableWriteTimers = new Map();
const durableWriting = new Set();
const durableInflight = new Map();
const durableDeferTimers = new Map();
const RICH_PREFIX = "<!--nap-rich-->";
const defaultNames = {
  4: "JUNSANG",
  5: "XIAO",
  6: "SOFIJA",
  p1: "여수명가",
  p2: "달링하버",
  p3: "니부랄",
  p4: "Napkins Gag",
  p5: "Napkins Music",
  p6: "Dosie"
};
const imageCache = new Map();
let selectedInlineImage = null;
const IMAGE_RETENTION_MS = 60 * 24 * 60 * 60 * 1000;
const PHOTO_KEEP_FROM = Date.parse("2026-12-16T00:00:00+09:00");
const expiringFieldIds = new Set([
  "daily",
  "memo-0-content",
  "memo-2-content"
]);

function imageIsExpired(createdAt) {
  if (!createdAt) return false;
  return Date.now() - Math.max(createdAt, PHOTO_KEEP_FROM) >= IMAGE_RETENTION_MS;
}

function setStatus(message, type = "") {
  status.textContent = message;
  status.className = `save-status ${type}`.trim();
}

function updateToday() {
  const now = new Date();
  today.dateTime = new Intl.DateTimeFormat("sv-SE").format(now);
  today.textContent = new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short"
  }).format(now);
}

function readJson(key, fallback = {}) {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") || fallback;
  } catch {
    localStorage.removeItem(key);
    return fallback;
  }
}

function scheduleSave(fieldId, value) {
  if (!remoteReady.has(fieldId)) return;
  setStatus(writeRemote ? "공유 저장 중..." : "이 기기에 저장됨");
  clearTimeout(timers.get(fieldId));
  timers.set(fieldId, setTimeout(async () => {
    if (!writeRemote || !remoteReady.has(fieldId)) return;
    try {
      await writeRemote(fieldId, value);
      setStatus("실시간 공유됨", "connected");
    } catch (error) {
      console.error(error);
      setStatus("공유 저장 실패", "error");
    }
  }, 400));
}

function registerBinding(fieldId, options) {
  bindings.set(fieldId, options);
}

function usablePhoto(value, id) {
  const photo = String(value || "").trim();
  const fallback = defaultPhotos[id] || "";
  if (!photo) return fallback;
  if (id && photo.includes(`person-${id}.jpg`)) return fallback || photo;
  return photo;
}

function photoKey(src) {
  const value = String(src || "").trim();
  if (!value || value.startsWith("data:")) return value;
  try {
    return new URL(value, location.href).href;
  } catch {
    return value;
  }
}

const photoRenderIds = new WeakMap();

function renderPhoto(picker, preview, value, id) {
  if (!picker || !preview) return;
  const memoId = id || picker.closest(".memo")?.dataset.memo;
  const src = usablePhoto(value, memoId);
  const fallback = defaultPhotos[memoId] || "";
  picker.classList.toggle("has-photo", Boolean(src || fallback));
  if (!src) {
    if (fallback) preview.src = fallback;
    else preview.removeAttribute("src");
    return;
  }
  if (photoKey(preview.getAttribute("src") || preview.src) === photoKey(src)) return;

  const token = (photoRenderIds.get(preview) || 0) + 1;
  photoRenderIds.set(preview, token);
  const apply = (nextSrc) => {
    if (photoRenderIds.get(preview) !== token) return;
    preview.src = nextSrc;
    picker.classList.add("has-photo");
  };

  if (preview.complete && preview.naturalWidth > 0) {
    const loader = new Image();
    loader.onload = () => apply(src);
    loader.onerror = () => {
      if (fallback && photoKey(src) !== photoKey(fallback)) apply(fallback);
    };
    loader.src = src;
    return;
  }
  apply(src);
}

function bindPhotoFallback(preview, picker, id) {
  if (!preview || preview.dataset.fallbackBound) return;
  preview.dataset.fallbackBound = "1";
  preview.addEventListener("error", () => {
    const fallback = defaultPhotos[id] || "";
    const current = preview.getAttribute("src") || "";
    if (fallback && photoKey(current) !== photoKey(fallback)) {
      preview.src = fallback;
      picker?.classList.add("has-photo");
      return;
    }
    if (preview.dataset.retried === "1") return;
    preview.dataset.retried = "1";
    const retrySrc = fallback || current;
    if (!retrySrc) return;
    preview.src = `${retrySrc}${retrySrc.includes("?") ? "&" : "?"}retry=1`;
    picker?.classList.add("has-photo");
  });
}

function readStoredPhoto(id) {
  try {
    return localStorage.getItem(`simple-memo-photo-${id}`) || "";
  } catch {
    return "";
  }
}

function writeStoredPhoto(id, value) {
  try {
    localStorage.setItem(`simple-memo-photo-${id}`, value || "");
  } catch (error) {
    console.error(error);
  }
}

async function loadFirebaseApi() {
  const [appModule, authModule, firestoreModule] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js"),
    import("https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js"),
    import("https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js")
  ]);
  initializeApp = appModule.initializeApp;
  getAuth = authModule.getAuth;
  signInAnonymously = authModule.signInAnonymously;
  collection = firestoreModule.collection;
  deleteDoc = firestoreModule.deleteDoc;
  doc = firestoreModule.doc;
  getDoc = firestoreModule.getDoc;
  getFirestore = firestoreModule.getFirestore;
  onSnapshot = firestoreModule.onSnapshot;
  runTransaction = firestoreModule.runTransaction;
  serverTimestamp = firestoreModule.serverTimestamp;
  setDoc = firestoreModule.setDoc;
}

function compressPhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const image = new Image();
      image.onerror = reject;
      image.onload = () => {
        const canvas = document.createElement("canvas");
        const size = 160;
        const scale = Math.max(size / image.width, size / image.height);
        const width = image.width * scale;
        const height = image.height * scale;
        canvas.width = size;
        canvas.height = size;
        canvas.getContext("2d").drawImage(
          image,
          (size - width) / 2,
          (size - height) / 2,
          width,
          height
        );
        resolve(canvas.toDataURL("image/jpeg", .82));
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function sanitizeRichHtml(html) {
  const source = document.createElement("div");
  const output = document.createElement("div");
  source.innerHTML = html;

  function copyNode(node, parent) {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(document.createTextNode(node.textContent));
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.tagName;

    if (tag === "BR") {
      parent.append(document.createElement("br"));
      return;
    }

    if (tag === "IMG") {
      const imageId = node.dataset.imageId || "";
      if (!/^[a-zA-Z0-9-]{10,80}$/.test(imageId)) return;
      const image = document.createElement("img");
      image.dataset.imageId = imageId;
      const width = Number(node.dataset.width);
      if (Number.isFinite(width) && width >= 10 && width <= 100) {
        image.dataset.width = String(width);
        image.style.width = `${width}%`;
      }
      image.draggable = false;
      image.alt = "붙여넣은 이미지";
      image.title = "클릭 후 우측 아래를 드래그해 크기 조절";
      parent.append(image);
      return;
    }

    if (tag === "A") {
      for (const child of node.childNodes) copyNode(child, parent);
      return;
    }

    const container = tag === "DIV" ? document.createElement("div") : parent;
    for (const child of node.childNodes) copyNode(child, container);
    if (container !== parent) parent.append(container);
  }

  for (const child of source.childNodes) copyNode(child, output);
  return output.innerHTML;
}

function getEditorValue(editor) {
  return RICH_PREFIX + sanitizeRichHtml(editor.innerHTML);
}

function setEditorValue(editor, value) {
  if (value.startsWith(RICH_PREFIX)) {
    editor.innerHTML = sanitizeRichHtml(value.slice(RICH_PREFIX.length));
  } else {
    editor.textContent = value;
  }
  hydrateEditorImages(editor);
  linkifyEditorUrls(editor);
}

function hydrateEditorImages(root = document) {
  root.querySelectorAll("img[data-image-id]").forEach((image) => {
    const dataUrl = imageCache.get(image.dataset.imageId);
    if (dataUrl) image.src = dataUrl;
  });
}

function getImageIds(editor) {
  return new Set(
    [...editor.querySelectorAll("img[data-image-id]")]
      .map((image) => image.dataset.imageId)
  );
}

function clearSelectedImage() {
  selectedInlineImage?.classList.remove("selected");
  selectedInlineImage = null;
}

function selectInlineImage(image) {
  if (selectedInlineImage === image) return;
  selectedInlineImage?.classList.remove("selected");
  selectedInlineImage = image;
  image.classList.add("selected");
}

document.addEventListener("pointerdown", (event) => {
  if (event.target.closest("img[data-image-id]")) return;
  clearSelectedImage();
});

const MAX_IMAGE_DATA_URL = 420000;

function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      if (image.naturalWidth) resolve(image);
      else reject(new Error("이미지를 읽지 못했습니다"));
    };
    image.onerror = () => reject(new Error("이미지를 읽지 못했습니다"));
    image.src = url;
  });
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("이미지 변환 실패"));
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

function isWebpBlob(header) {
  return header[0] === 0x52 && header[1] === 0x49 && header[2] === 0x46 && header[3] === 0x46
    && header[8] === 0x57 && header[9] === 0x45 && header[10] === 0x42 && header[11] === 0x50;
}

async function canvasToImageDataUrl(canvas, mimeType, quality) {
  try {
    const dataUrl = canvas.toDataURL(mimeType, quality);
    if (dataUrl.startsWith(`data:${mimeType};base64,`)) return dataUrl;
  } catch {
    // 일부 모바일 브라우저는 toDataURL에서 요청한 형식을 거절한다.
  }

  const blob = await new Promise((resolve) => {
    canvas.toBlob((result) => resolve(result), mimeType, quality);
  });
  if (!blob) return "";
  if (mimeType === "image/webp") {
    const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    if (!isWebpBlob(header)) return "";
  }
  const typed = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
  const dataUrl = await blobToDataUrl(typed);
  return String(dataUrl).startsWith(`data:${mimeType};base64,`) ? String(dataUrl) : "";
}

async function canvasToStoredDataUrl(canvas, quality) {
  return await canvasToImageDataUrl(canvas, "image/webp", quality)
    || canvasToImageDataUrl(canvas, "image/jpeg", quality);
}

async function renderImageCanvas(source, maxEdge) {
  if (source instanceof Blob && typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(source);
      const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close?.();
      return canvas;
    } catch {
      // HEIC 등 createImageBitmap이 거절하면 Image 디코더로 다시 시도한다.
    }
  }

  let objectUrl = "";
  const imageUrl = source instanceof Blob ? (objectUrl = URL.createObjectURL(source)) : source;
  try {
    const image = await loadImageElement(imageUrl);
    const scale = Math.min(1, maxEdge / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

async function compressToWebpDataUrl(source) {
  const longestBudget = window.matchMedia("(max-width: 900px)").matches ? 1280 : 1600;
  let canvas = await renderImageCanvas(source, longestBudget);
  let quality = .86;

  for (let attempt = 0; attempt < 12; attempt += 1) {
    const dataUrl = await canvasToStoredDataUrl(canvas, quality);
    if (!dataUrl) throw new Error("이미지 변환 실패");
    if (dataUrl.length < MAX_IMAGE_DATA_URL) return dataUrl;
    if (quality > .46) {
      quality = Math.round((quality - .12) * 100) / 100;
      continue;
    }

    const next = document.createElement("canvas");
    next.width = Math.max(240, Math.round(canvas.width * .72));
    next.height = Math.max(1, Math.round(canvas.height * (next.width / canvas.width)));
    const context = next.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, next.width, next.height);
    context.drawImage(canvas, 0, 0, next.width, next.height);
    canvas = next;
    quality = .7;
  }

  throw new Error("이미지가 너무 큽니다");
}

function insertNodeAtRange(editor, range, node) {
  editor.focus();
  const target = range && editor.contains(range.commonAncestorContainer)
    ? range
    : document.createRange();

  if (!range || !editor.contains(range.commonAncestorContainer)) {
    target.selectNodeContents(editor);
    target.collapse(false);
  }

  target.deleteContents();
  const lastInserted = node.nodeType === Node.DOCUMENT_FRAGMENT_NODE
    ? node.lastChild
    : node;
  target.insertNode(node);
  if (lastInserted) target.setStartAfter(lastInserted);
  target.collapse(true);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(target);
  editor.dispatchEvent(new Event("input", { bubbles: true }));
}

function isImageFile(file) {
  if (!file) return false;
  const type = file.type || "";
  if (type.startsWith("image/")) return true;
  const name = file.name || "";
  if (/\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i.test(name)) return true;
  if (type === "application/octet-stream") return true;
  return !type && !name;
}

function clipboardMayContainImage(clipboard, html) {
  if (/<img\b/i.test(html || "")) return true;
  const types = [...(clipboard?.types || [])];
  return types.some((type) => type === "Files" || type.startsWith("image/"));
}

function snapshotClipboardImages(clipboard) {
  if (!clipboard) return [];
  const files = [];
  const seen = new Set();

  function push(file) {
    if (!file || !isImageFile(file)) return;
    const key = `${file.type}|${file.size}|${file.lastModified}|${file.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    files.push(file);
  }

  const listedFiles = clipboard.files?.length ? clipboard.files : null;
  if (listedFiles) {
    for (let index = 0; index < listedFiles.length; index += 1) push(listedFiles[index]);
  } else if (clipboard.items) {
    for (let index = 0; index < clipboard.items.length; index += 1) {
      const item = clipboard.items[index];
      const type = item.type || "";
      if (item.kind !== "file" && !type.startsWith("image/")) continue;
      push(item.getAsFile?.());
    }
  }

  if (files.length) {
    const pending = files.map((file) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      const type = file.type?.startsWith("image/") ? file.type : "";
      reader.onerror = () => reject(new Error("이미지를 읽지 못했습니다"));
      reader.onload = () => {
        if (!reader.result?.byteLength) {
          resolve(null);
          return;
        }
        resolve(new Blob([reader.result], type ? { type } : undefined));
      };
      reader.readAsArrayBuffer(file);
    }));
    pending.reliable = files.some((file) => file.size > 0);
    return pending;
  }

  const dataUrl = readClipboardDataUrl(clipboard);
  if (!dataUrl) return [];
  const pending = [Promise.resolve(dataUrl)];
  pending.reliable = true;
  return pending;
}

function readClipboardText(clipboard, type) {
  if (!clipboard) return "";
  try {
    return clipboard.getData(type) || "";
  } catch {
    return "";
  }
}

function readClipboardDataUrl(clipboard) {
  const html = readClipboardText(clipboard, "text/html");
  const match = html.match(/src=["'](data:image\/[\s\S]+?)["']/i);
  return (match?.[1] || "").replace(/\s/g, "");
}

function editorFromSelection() {
  const active = document.activeElement?.closest?.(".memo-content");
  if (active) return active;
  const node = window.getSelection()?.anchorNode;
  const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  return element?.closest?.(".memo-content") || null;
}

function editorForPasteEvent(event) {
  const target = event.target?.nodeType === Node.ELEMENT_NODE
    ? event.target
    : event.target?.parentElement;
  return target?.closest?.(".memo-content") || editorFromSelection();
}

function currentEditorRange(editor) {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) return null;
  return range.cloneRange();
}

function waitForImage(image) {
  if (image.naturalWidth) return Promise.resolve();

  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(fail, 8000);
    const poll = setInterval(() => {
      if (image.naturalWidth) finish();
    }, 40);

    function finish() {
      if (settled || !image.naturalWidth) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      resolve();
    }

    function fail() {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      reject(new Error("이미지를 읽지 못했습니다"));
    }

    image.addEventListener("load", finish, { once: true });
    image.addEventListener("error", fail, { once: true });
    image.decode?.().then(finish).catch(() => {});
  });
}

async function blobFromDisplayedImage(image) {
  await waitForImage(image);
  const maxEdge = 1600;
  const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", .92));
  if (!blob) throw new Error("이미지를 읽지 못했습니다");
  return blob;
}

function pixelsFromImage(image) {
  const src = image.currentSrc || image.src || "";
  if (!src) return Promise.reject(new Error("이미지를 읽지 못했습니다"));
  return blobFromDisplayedImage(image).catch((error) => {
    if (src.startsWith("data:")) return src;
    throw error;
  });
}

async function insertInlineImage(editor, range, source) {
  if (!saveSharedImage) {
    setStatus("이미지 공유 연결 중...", "error");
    return false;
  }

  try {
    setStatus("이미지 업로드 중...");
    const dataUrl = await compressToWebpDataUrl(source);
    const imageId = await saveSharedImage(dataUrl);
    const fragment = document.createDocumentFragment();
    const image = document.createElement("img");
    image.src = dataUrl;
    image.dataset.imageId = imageId;
    image.draggable = false;
    image.alt = "붙여넣은 이미지";
    image.title = "눌러서 크기 조절";
    fragment.append(image, document.createElement("br"));
    insertNodeAtRange(editor, range, fragment);
    setStatus("이미지 공유됨", "connected");
    return true;
  } catch (error) {
    console.error(error);
    setStatus("이미지 업로드 실패", "error");
    return false;
  }
}

function trimUrlTail(value) {
  let url = value;
  while (/[.,;:!?]$/.test(url)) url = url.slice(0, -1);
  if (url.endsWith(")") && !url.includes("(")) url = url.slice(0, -1);
  if (url.endsWith("]") && !url.includes("[")) url = url.slice(0, -1);
  return url;
}

function safeHref(raw) {
  let value = String(raw || "").trim();
  if (/^www\./i.test(value)) value = `https://${value}`;
  if (!/^https?:\/\//i.test(value)) return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    if (!url.hostname || (!url.hostname.includes(".") && url.hostname !== "localhost")) return "";
    return url.href;
  } catch {
    return "";
  }
}

function socialKind(href) {
  let host = "";
  try {
    host = new URL(href).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
  if (host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com")) return "youtube";
  if (host === "instagram.com" || host === "instagr.am" || host.endsWith(".instagram.com")) return "instagram";
  if (host === "tiktok.com" || host.endsWith(".tiktok.com")) return "tiktok";
  if (host === "facebook.com" || host === "fb.com" || host === "fb.watch" || host.endsWith(".facebook.com")) return "facebook";
  if (host === "x.com" || host === "twitter.com" || host.endsWith(".twitter.com")) return "x";
  if (host === "threads.net" || host.endsWith(".threads.net")) return "threads";
  return "";
}

function socialLabel(kind) {
  return {
    youtube: "유튜브",
    instagram: "인스타그램",
    tiktok: "틱톡",
    facebook: "페이스북",
    x: "X",
    threads: "스레드"
  }[kind] || "";
}

function createLink(href, label) {
  const anchor = document.createElement("a");
  anchor.setAttribute("href", href);
  anchor.setAttribute("target", "_blank");
  anchor.setAttribute("rel", "noopener noreferrer");
  anchor.textContent = label;
  const kind = socialKind(href);
  if (kind) {
    anchor.className = `social-link social-${kind}`;
    anchor.setAttribute("aria-label", socialLabel(kind));
    anchor.title = socialLabel(kind);
  }
  return anchor;
}

function appendLinkifiedText(fragment, line) {
  const pattern = /(?:https?:\/\/|www\.)[^\s<>"']+/gi;
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    const index = match.index ?? 0;
    const raw = trimUrlTail(match[0]);
    const href = safeHref(raw);
    if (index > last) fragment.append(document.createTextNode(line.slice(last, index)));
    if (href && raw) {
      fragment.append(createLink(href, raw));
      const tail = match[0].slice(raw.length);
      if (tail) fragment.append(document.createTextNode(tail));
    } else {
      fragment.append(document.createTextNode(match[0]));
    }
    last = index + match[0].length;
  }
  if (last < line.length) fragment.append(document.createTextNode(line.slice(last)));
}

function linkifyTypedSpan(node, spanStart, spanText, moveCaret) {
  if (!node?.isConnected || node.nodeType !== Node.TEXT_NODE) return false;
  if (node.parentElement?.closest("a")) return false;
  if (!spanText || node.data.slice(spanStart, spanStart + spanText.length) !== spanText) return false;

  const pattern = /(?:https?:\/\/|www\.)[^\s<>"']+/gi;
  const pieces = [];
  let last = 0;
  let found = false;
  for (const match of spanText.matchAll(pattern)) {
    const index = match.index ?? 0;
    const raw = trimUrlTail(match[0]);
    const href = safeHref(raw);
    if (!href || !raw) continue;
    if (index > last) pieces.push(spanText.slice(last, index));
    pieces.push(createLink(href, raw));
    const tail = match[0].slice(raw.length);
    if (tail) pieces.push(tail);
    last = index + match[0].length;
    found = true;
  }
  if (!found) return false;
  if (last < spanText.length) pieces.push(spanText.slice(last));

  const fragment = document.createDocumentFragment();
  let lastPiece = null;
  for (const piece of pieces) {
    if (piece === "") continue;
    lastPiece = typeof piece === "string" ? document.createTextNode(piece) : piece;
    fragment.append(lastPiece);
  }
  if (!lastPiece) return false;

  const range = document.createRange();
  range.setStart(node, spanStart);
  range.setEnd(node, spanStart + spanText.length);
  range.deleteContents();
  range.insertNode(fragment);

  if (moveCaret && lastPiece.isConnected) {
    const caret = document.createRange();
    caret.setStartAfter(lastPiece);
    caret.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(caret);
  }
  return true;
}

function linkifyEditorUrls(editor) {
  if (!editor) return;
  const nodes = [];
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    if (!current.parentElement?.closest("a") && /(?:https?:\/\/|www\.)/i.test(current.data)) {
      nodes.push(current);
    }
    current = walker.nextNode();
  }
  for (const node of nodes) {
    if (node.isConnected) linkifyTypedSpan(node, 0, node.data, false);
  }
}

function createTypingLinkTracker(editor) {
  let node = null;
  let start = 0;
  let text = "";

  function reset() {
    node = null;
    start = 0;
    text = "";
  }

  function caretIsAtTypedEnd() {
    const selection = window.getSelection();
    if (!node || !selection?.rangeCount || !selection.isCollapsed) return false;
    return selection.anchorNode === node && selection.anchorOffset === start + text.length;
  }

  function commit(moveCaret) {
    if (!node || !text || !node.isConnected || !editor.contains(node)) {
      reset();
      return false;
    }
    const spanNode = node;
    const spanStart = start;
    const spanText = text;
    reset();
    return linkifyTypedSpan(spanNode, spanStart, spanText, moveCaret);
  }

  function noteInsert(data) {
    if (!data) return false;
    const selection = window.getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed) return commit(false);
    const caretNode = selection.anchorNode;
    const caretOffset = selection.anchorOffset;
    if (
      caretNode?.nodeType !== Node.TEXT_NODE
      || !editor.contains(caretNode)
      || caretNode.parentElement?.closest("a")
    ) {
      return commit(false);
    }

    const insertedStart = caretOffset - data.length;
    if (insertedStart < 0 || caretNode.data.slice(insertedStart, caretOffset) !== data) {
      return commit(false);
    }

    const continues = node === caretNode && start + text.length === insertedStart;
    let spanNode = caretNode;
    let spanStart = insertedStart;
    let spanText = data;
    if (continues) {
      spanStart = start;
      spanText = text + data;
    } else if (node) {
      commit(false);
      const selectionAfter = window.getSelection();
      if (!selectionAfter?.rangeCount || !selectionAfter.isCollapsed) return false;
      const nodeAfter = selectionAfter.anchorNode;
      const offsetAfter = selectionAfter.anchorOffset;
      if (nodeAfter?.nodeType !== Node.TEXT_NODE || !editor.contains(nodeAfter)) return false;
      const startAfter = offsetAfter - data.length;
      if (startAfter < 0 || nodeAfter.data.slice(startAfter, offsetAfter) !== data) return false;
      spanNode = nodeAfter;
      spanStart = startAfter;
      spanText = data;
    }

    const dataIsUrl = /^(?:https?:\/\/|www\.)\S+$/i.test(data);
    if (!/\s/.test(spanText) && !dataIsUrl) {
      node = spanNode;
      start = spanStart;
      text = spanText;
      return false;
    }

    reset();
    return linkifyTypedSpan(spanNode, spanStart, spanText, true);
  }

  function noteDelete() {
    if (!node || !node.isConnected) return reset();
    const selection = window.getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed || selection.anchorNode !== node) return reset();
    const offset = selection.anchorOffset;
    if (offset < start || offset > start + text.length) return reset();
    const current = node.data.slice(start, offset);
    if (!text.startsWith(current)) return reset();
    const leftover = text.slice(current.length);
    if (leftover && node.data.slice(offset, offset + leftover.length) === leftover) return reset();
    text = current;
    if (!text) reset();
  }

  return { reset, commit, noteInsert, noteDelete, caretIsAtTypedEnd };
}

function insertPlainText(editor, text) {
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const fragment = document.createDocumentFragment();
  const lines = text.replace(/\r/g, "").split("\n");

  lines.forEach((line, index) => {
    if (index) fragment.append(document.createElement("br"));
    appendLinkifiedText(fragment, line);
  });

  insertNodeAtRange(editor, range, fragment);
}

updateToday();
setInterval(updateToday, 60000);

registerBinding("daily", {
  get: () => dailyText.value,
  set: (value, options) => {
    const apply = options?.force || document.activeElement !== dailyText;
    if (apply) dailyText.value = value;
    localStorage.setItem("daily-text", value);
    fitDailyText();
    return apply;
  }
});

function fitDailyText() {
  dailyText.style.height = "auto";
  dailyText.style.height = `${dailyText.scrollHeight}px`;
}

dailyText.addEventListener("keydown", (event) => {
  if (event.key === "Enter") event.preventDefault();
});

dailyText.addEventListener("input", () => {
  fitDailyText();
  localStorage.setItem("daily-text", dailyText.value);
  scheduleSave("daily", dailyText.value);
});

fitDailyText();
window.addEventListener("resize", fitDailyText);

const personOpenPanel = document.getElementById("person-open-panel");
const personDetailHome = new WeakMap();

function personDetailNodes(memo) {
  const nameRow = memo.querySelector(".name-row");
  const nameBlock = memo.querySelector(".name-block");
  const title = memo.querySelector(".memo-title");
  const content = memo.querySelector(".memo-content");
  return {
    titleHome: nameRow,
    titleNode: nameBlock || title,
    content
  };
}

function restorePersonDetails(memo) {
  const home = personDetailHome.get(memo);
  if (!home?.titleNode || !home.content) return;
  home.titleHome?.append(home.titleNode);
  memo.append(home.content);
  personDetailHome.delete(memo);
}

function openPerson(memo) {
  const open = !memo.classList.contains("is-open");
  document.querySelectorAll(".person-memo").forEach((item) => {
    const isOpen = open && item === memo;
    if (!isOpen) restorePersonDetails(item);
    item.classList.toggle("is-open", isOpen);
    item.querySelector(".photo-picker")?.setAttribute("aria-pressed", String(isOpen));
  });
  if (!personOpenPanel) return;
  if (!open) {
    personOpenPanel.replaceChildren();
    personOpenPanel.hidden = true;
    return;
  }
  const nodes = personDetailNodes(memo);
  personDetailHome.set(memo, nodes);
  personOpenPanel.replaceChildren();
  if (nodes.titleNode) personOpenPanel.append(nodes.titleNode);
  if (nodes.content) personOpenPanel.append(nodes.content);
  personOpenPanel.hidden = false;
}

function durableKindFor(memo) {
  if (memo.classList.contains("person-memo")) return "people";
  if (memo.classList.contains("project-memo")) return "projects";
  return "";
}

function emptyDurableNote() {
  return {
    revision: 0,
    syncedRevision: 0,
    updatedAt: 0,
    pending: false,
    title: "",
    content: "",
    photo: "",
    base: null
  };
}

function noteFields(note) {
  return {
    title: String(note?.title || ""),
    content: String(note?.content || ""),
    photo: String(note?.photo || "")
  };
}

function normalizeDurableNote(raw) {
  const note = emptyDurableNote();
  if (!raw || typeof raw !== "object") return note;
  note.revision = Math.max(0, Math.round(Number(raw.revision) || 0));
  note.syncedRevision = Math.max(0, Math.round(Number(raw.syncedRevision) || 0));
  note.updatedAt = Math.max(0, Number(raw.updatedAt) || 0);
  note.pending = Boolean(raw.pending);
  note.title = String(raw.title || "");
  note.content = String(raw.content || "");
  note.photo = String(raw.photo || "");
  note.base = raw.base && typeof raw.base === "object" ? noteFields(raw.base) : null;
  return note;
}

function persistDurableStore(kind) {
  const store = durableStores[kind];
  try {
    localStorage.setItem(store.key, JSON.stringify(store.records));
  } catch (error) {
    console.error(error);
  }
}

function loadDurableStores() {
  try {
    Object.keys(durableStores).forEach((kind) => {
      const store = durableStores[kind];
      let parsed = {};
      try {
        parsed = JSON.parse(localStorage.getItem(store.key) || "{}") || {};
      } catch {
        parsed = {};
      }
      store.ids.forEach((id) => {
        if (parsed[id]) {
          const note = normalizeDurableNote(parsed[id]);
          if (note.pending && note.syncedRevision === 0) note.pending = false;
          store.records[id] = note;
          return;
        }
        store.records[id] = emptyDurableNote();
      });
      persistDurableStore(kind);
    });
  } catch (error) {
    console.error(error);
    Object.keys(durableStores).forEach((kind) => {
      const store = durableStores[kind];
      store.ids.forEach((id) => {
        if (!store.records[id]) store.records[id] = emptyDurableNote();
      });
    });
  }
}

function durableNoteUsesImage(imageId) {
  if (!imageId) return false;
  if (document.querySelector(`.person-memo img[data-image-id="${CSS.escape(imageId)}"], .project-memo img[data-image-id="${CSS.escape(imageId)}"]`)) {
    return true;
  }
  return Object.values(durableStores).some((store) => (
    Object.values(store.records).some((note) => String(note.content || "").includes(imageId))
  ));
}

function noteIsBlank(value) {
  return !String(value || "").replace(RICH_PREFIX, "").replace(/<br\s*\/?>/gi, "").replace(/&nbsp;/gi, "").trim();
}

function stashDurableConflict(kind, id, note) {
  try {
    localStorage.setItem(`nap-note-conflict-${kind}-${id}`, JSON.stringify({
      title: note.title || "",
      content: note.content || "",
      photo: note.photo || "",
      revision: note.revision || 0,
      syncedRevision: note.syncedRevision || 0,
      savedAt: Date.now()
    }));
  } catch (error) {
    console.error(error);
  }
}

function mergeDurableFields(base, local, remote) {
  if (!base) return null;
  const merged = {};
  for (const field of ["title", "content", "photo"]) {
    if (local[field] === base[field] || local[field] === remote[field]) merged[field] = remote[field];
    else if (remote[field] === base[field]) merged[field] = local[field];
    else return null;
  }
  return merged;
}

function backupDurableConflict(kind, id, note) {
  if (!durableDb || !durableUid) return;
  const entryId = `${kind}-${id}-conflict-${Date.now()}-${durableUid.slice(0, 6)}`;
  setDoc(doc(durableDb, "boards", boardId, "noteHistory", entryId), {
    kind,
    id,
    ...noteFields(note),
    revision: Math.max(1, note.syncedRevision || 0),
    savedAt: serverTimestamp(),
    savedBy: durableUid
  }).catch((error) => console.error(error));
}

function keepRemoteDurableNote(kind, id, remote) {
  const store = durableStores[kind];
  const local = store.records[id];
  if (local?.pending && (local.title !== remote.title || local.content !== remote.content || local.photo !== remote.photo)) {
    stashDurableConflict(kind, id, local);
    backupDurableConflict(kind, id, local);
  }
  store.records[id] = {
    revision: remote.revision,
    syncedRevision: remote.revision,
    updatedAt: Date.now(),
    pending: false,
    ...noteFields(remote),
    base: noteFields(remote)
  };
  persistDurableStore(kind);
  store.editors[id]?.apply(store.records[id]);
}

function queueDurableSave(kind, id) {
  const key = `${kind}:${id}`;
  clearTimeout(durableWriteTimers.get(key));
  durableWriteTimers.set(key, setTimeout(() => {
    flushDurableSave(kind, id);
  }, 250));
}

function markDurableEdit(kind, id, patch) {
  const store = durableStores[kind];
  const current = store.records[id] || emptyDurableNote();
  store.records[id] = {
    ...current,
    ...patch,
    revision: current.revision + 1,
    updatedAt: Date.now(),
    pending: true
  };
  persistDurableStore(kind);
  queueDurableSave(kind, id);
}

async function flushDurableSave(kind, id) {
  const key = `${kind}:${id}`;
  const store = durableStores[kind];
  const outgoing = store.records[id];
  if (!durableDb || !durableUid || !outgoing?.pending || durableWriting.has(key)) return;
  durableWriting.add(key);
  setStatus(kind === "people" ? "사람 메모 저장 중..." : "프로젝트 메모 저장 중...");
  const noteRef = doc(durableDb, "boards", boardId, kind, id);
  try {
    let savedRevision = 0;
    let keptRemote = null;
    let written = null;
    await runTransaction(durableDb, async (transaction) => {
      savedRevision = 0;
      keptRemote = null;
      written = noteFields(outgoing);
      const snapshot = await transaction.get(noteRef);
      const remoteRevision = snapshot.exists() ? Math.max(0, Math.round(Number(snapshot.data().revision) || 0)) : 0;
      if (snapshot.exists() && remoteRevision !== outgoing.syncedRevision) {
        const remote = noteFields(snapshot.data());
        const merged = mergeDurableFields(outgoing.base, noteFields(outgoing), remote);
        if (!merged || remoteRevision < outgoing.syncedRevision) {
          keptRemote = { ...remote, revision: remoteRevision };
          savedRevision = -1;
          return;
        }
        written = merged;
      }
      if (snapshot.exists() && remoteRevision > 0) {
        const historyRef = doc(durableDb, "boards", boardId, "noteHistory", `${kind}-${id}-${remoteRevision}`);
        const historySnap = await transaction.get(historyRef);
        if (!historySnap.exists()) {
          transaction.set(historyRef, {
            kind,
            id,
            title: String(snapshot.data().title || ""),
            content: String(snapshot.data().content || ""),
            photo: String(snapshot.data().photo || ""),
            revision: remoteRevision,
            savedAt: serverTimestamp(),
            savedBy: durableUid
          });
        }
      }
      const nextRevision = remoteRevision + 1;
      durableInflight.set(key, nextRevision);
      transaction.set(noteRef, {
        ...written,
        revision: nextRevision,
        baseRevision: remoteRevision,
        updatedAt: serverTimestamp(),
        updatedBy: durableUid
      });
      savedRevision = nextRevision;
    });
    const current = store.records[id];
    if (savedRevision === -1 && keptRemote) {
      keepRemoteDurableNote(kind, id, keptRemote);
      setStatus("최신 메모를 유지함", "connected");
      return;
    }
    if (savedRevision > 0) {
      current.syncedRevision = savedRevision;
      if (current.revision < savedRevision) current.revision = savedRevision;
      current.base = { ...written };
      let mergedIn = false;
      ["title", "content", "photo"].forEach((field) => {
        if (written[field] !== outgoing[field] && current[field] === outgoing[field]) {
          current[field] = written[field];
          mergedIn = true;
        }
      });
      persistDurableStore(kind);
      if (mergedIn) store.editors[id]?.apply(current);
    }
    if (savedRevision && current.pending && current.updatedAt === outgoing.updatedAt) {
      current.revision = savedRevision;
      current.syncedRevision = savedRevision;
      current.pending = false;
      persistDurableStore(kind);
      setStatus(kind === "people" ? "사람 메모 저장됨" : "프로젝트 메모 저장됨", "connected");
    } else if (current.pending) {
      queueDurableSave(kind, id);
    }
  } catch (error) {
    console.error(error);
    if (error?.code === "permission-denied") {
      try {
        const snapshot = await getDoc(noteRef);
        if (snapshot.exists()) {
          keepRemoteDurableNote(kind, id, {
            title: String(snapshot.data().title || ""),
            content: String(snapshot.data().content || ""),
            photo: String(snapshot.data().photo || ""),
            revision: Math.max(0, Math.round(Number(snapshot.data().revision) || 0))
          });
          setStatus("최신 메모를 유지함", "connected");
          return;
        }
      } catch (readError) {
        console.error(readError);
      }
    }
    setStatus(kind === "people" ? "사람 메모 저장 실패" : "프로젝트 메모 저장 실패", "error");
    durableWriteTimers.set(key, setTimeout(() => flushDurableSave(kind, id), 2000));
  } finally {
    durableWriting.delete(key);
    durableInflight.delete(key);
  }
}

function applyDurableNote(kind, id, remote) {
  const store = durableStores[kind];
  const local = store.records[id] || emptyDurableNote();
  const remoteRevision = Math.max(0, Math.round(Number(remote.revision) || 0));
  const remoteNote = {
    title: String(remote.title || ""),
    content: String(remote.content || ""),
    photo: String(remote.photo || "")
  };
  const editor = store.editors[id];
  if (local.pending) {
    if (
      remoteRevision >= local.revision
      && remoteNote.title === local.title
      && remoteNote.content === local.content
      && remoteNote.photo === local.photo
    ) {
      local.revision = remoteRevision;
      local.syncedRevision = remoteRevision;
      local.base = { ...remoteNote };
      local.pending = false;
      persistDurableStore(kind);
      return;
    }
    if (remoteRevision === durableInflight.get(`${kind}:${id}`) && remote.updatedBy === durableUid) {
      local.syncedRevision = remoteRevision;
      local.base = { ...remoteNote };
      if (local.revision < remoteRevision) local.revision = remoteRevision;
      persistDurableStore(kind);
      return;
    }
    if (remoteRevision !== local.syncedRevision) queueDurableSave(kind, id);
    return;
  }
  if (remoteRevision < local.syncedRevision) {
    return;
  }
  if (
    remoteRevision === local.revision
    && remoteNote.title === local.title
    && remoteNote.content === local.content
    && remoteNote.photo === local.photo
  ) {
    local.syncedRevision = remoteRevision;
    local.base = { ...remoteNote };
    persistDurableStore(kind);
    return;
  }
  if (editor?.isEditing()) {
    clearTimeout(durableDeferTimers.get(`${kind}:${id}`));
    durableDeferTimers.set(`${kind}:${id}`, setTimeout(() => applyDurableNote(kind, id, remote), 2000));
    return;
  }
  store.records[id] = {
    revision: Math.max(remoteRevision, local.revision),
    syncedRevision: remoteRevision,
    updatedAt: Date.now(),
    pending: false,
    title: remoteNote.title,
    content: remoteNote.content,
    photo: remoteNote.photo || local.photo || (kind === "people" ? (defaultPhotos[id] || "") : ""),
    base: { ...remoteNote }
  };
  persistDurableStore(kind);
  editor?.apply(store.records[id]);
}

async function seedDurableNote(kind, id) {
  const noteRef = doc(durableDb, "boards", boardId, kind, id);
  await runTransaction(durableDb, async (transaction) => {
    const current = await transaction.get(noteRef);
    if (current.exists()) return;
    transaction.set(noteRef, {
      title: defaultNames[id] || "",
      content: "",
      photo: kind === "people" ? (defaultPhotos[id] || "") : "",
      revision: 1,
      baseRevision: 0,
      updatedAt: serverTimestamp(),
      updatedBy: durableUid
    });
  });
}

loadDurableStores();

startDurableNotesSync = (db, uid) => {
  durableDb = db;
  durableUid = uid;
  Object.keys(durableStores).forEach((kind) => {
    durableStores[kind].ids.forEach((id) => {
      const noteRef = doc(db, "boards", boardId, kind, id);
      onSnapshot(noteRef, (snapshot) => {
        if (!snapshot.exists()) {
          seedDurableNote(kind, id).catch((error) => {
            console.error(error);
            setStatus(kind === "people" ? "사람 메모 저장 실패" : "프로젝트 메모 저장 실패", "error");
          });
          return;
        }
        applyDurableNote(kind, id, snapshot.data());
        if (durableStores[kind].records[id]?.pending) queueDurableSave(kind, id);
      }, (error) => {
        console.error(error);
        setStatus(kind === "people" ? "사람 메모 연결 오류" : "프로젝트 메모 연결 오류", "error");
      });
      if (durableStores[kind].records[id]?.pending) queueDurableSave(kind, id);
    });
  });
};

window.addEventListener("pagehide", () => {
  Object.keys(durableStores).forEach((kind) => {
    durableStores[kind].ids.forEach((id) => {
      if (durableStores[kind].records[id]?.pending) flushDurableSave(kind, id);
    });
  });
});

document.querySelectorAll(".memo").forEach((memo) => {
  const index = memo.dataset.memo;
  const durableKind = durableKindFor(memo);
  const localKey = `simple-memo-${index}`;
  const title = memo.querySelector(".memo-title");
  const content = memo.querySelector(".memo-content");
  const photoInput = memo.querySelector(".photo-input");
  const photoPicker = memo.querySelector(".photo-picker");
  const photoPreview = memo.querySelector(".photo-preview");

  function syncStoryRing() {
    if (!photoPicker) return;
    const name = title.value.trim().toLowerCase();
    const isShimizu = name === "shimizu" || name === "시미즈";
    photoPicker.classList.toggle("story-ring", isShimizu);
    photoPicker.closest(".name-row")?.classList.toggle("has-role", isShimizu);
  }
  const previousMemo = index === "0" ? readJson("simple-memo") : {};
  const durableNote = durableKind ? durableStores[durableKind].records[index] : null;
  const saved = durableNote
    ? { title: durableNote.title, contentHtml: durableNote.content }
    : readJson(localKey, previousMemo);

  function personName(value) {
    if (!memo.classList.contains("person-memo")) return value;
    return String(value || "").toLocaleUpperCase("en-US");
  }

  title.value = personName(saved.title || defaultNames[index] || "");
  syncStoryRing();
  if (durableKind && saved.contentHtml) {
    setEditorValue(content, saved.contentHtml);
    content.dataset.placeholder = "내용을 입력하세요";
  } else {
    content.dataset.placeholder = "메모를 불러오는 중";
  }
  let lastLocalInput = 0;
  let resizeState = null;

  function saveLocalMemo() {
    localStorage.setItem(localKey, JSON.stringify({
      title: title.value,
      contentHtml: getEditorValue(content)
    }));
  }

  function saveDurableMemo() {
    if (!durableKind) return;
    const photo = photoInput ? usablePhoto(readStoredPhoto(index), index) : "";
    markDurableEdit(durableKind, index, {
      title: title.value,
      content: getEditorValue(content),
      photo
    });
  }

  if (durableKind) {
    durableStores[durableKind].editors[index] = {
      isEditing: () => (document.activeElement === title || document.activeElement === content)
        && Date.now() - lastLocalInput < 2000,
      apply: (note) => {
        const nextTitle = personName(note.title || defaultNames[index] || "");
        if (title.value !== nextTitle) title.value = nextTitle;
        if (getEditorValue(content) !== (note.content || "")) setEditorValue(content, note.content || "");
        content.dataset.placeholder = "내용을 입력하세요";
        saveLocalMemo();
        syncStoryRing();
        if (photoPicker) {
          const photo = usablePhoto(note.photo, index);
          writeStoredPhoto(index, photo);
          renderPhoto(photoPicker, photoPreview, photo, index);
        }
      }
    };
  }

  if (!durableKind) registerBinding(`memo-${index}-title`, {
    get: () => title.value,
    set: (value, options) => {
      const fallback = defaultNames[index] || "";
      const seeded = !value && fallback && options?.force;
      const next = personName(seeded ? fallback : value);
      const apply = options?.force || document.activeElement !== title;
      if (apply) title.value = next;
      saveLocalMemo();
      syncStoryRing();
      if (apply && next !== value) scheduleSave(`memo-${index}-title`, next);
      return apply;
    }
  });

  if (!durableKind) registerBinding(`memo-${index}-content`, {
    get: () => getEditorValue(content),
    set: (value, options) => {
      const apply = options?.force || document.activeElement !== content;
      if (apply) {
        setEditorValue(content, value);
        content.dataset.placeholder = "내용을 입력하세요";
      }
      saveLocalMemo();
      return apply;
    }
  });

  title.addEventListener("input", () => {
    const next = personName(title.value);
    if (next !== title.value) {
      const caret = title.selectionStart;
      title.value = next;
      if (caret != null) title.setSelectionRange(caret, caret);
    }
    lastLocalInput = Date.now();
    saveLocalMemo();
    syncStoryRing();
    if (durableKind) saveDurableMemo();
    else scheduleSave(`memo-${index}-title`, title.value);
  });

  let adoptingImages = false;
  let handlingPaste = false;
  let lastImagePaste = 0;
  let ignoreNativeUntil = 0;
  const urlTyping = createTypingLinkTracker(content);

  function editorRange() {
    return currentEditorRange(content) || (() => {
      const fallback = document.createRange();
      fallback.selectNodeContents(content);
      fallback.collapse(false);
      return fallback;
    })();
  }

  async function consumeClipboardImages(range, pending) {
    handlingPaste = true;
    let uploaded = false;

    try {
      const sources = (await Promise.all(pending)).filter(Boolean);
      for (const source of sources) {
        uploaded = await insertInlineImage(content, range, source) || uploaded;
      }
    } catch (error) {
      console.error(error);
      setStatus("이미지 업로드 실패", "error");
    } finally {
      handlingPaste = false;
    }

    if (!uploaded) {
      adoptNativeImages();
      return;
    }

    ignoreNativeUntil = Date.now() + 1200;
    content.querySelectorAll("img:not([data-image-id])").forEach((image) => image.remove());
    content.dispatchEvent(new Event("input", { bubbles: true }));
  }

  async function adoptNativeImages() {
    if (adoptingImages || handlingPaste || Date.now() < ignoreNativeUntil) return;
    const images = [...content.querySelectorAll("img:not([data-image-id]):not(.uploading)")];
    const jobs = [];

    for (const image of images) {
      const src = image.currentSrc || image.src || "";
      if (!src) continue;
      image.classList.add("uploading");
      jobs.push({ image, pending: pixelsFromImage(image) });
    }

    if (!jobs.length) return;
    adoptingImages = true;

    if (!saveSharedImage) {
      for (const job of jobs) job.image.remove();
      adoptingImages = false;
      setStatus("이미지 공유 연결 중...", "error");
      content.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }

    setStatus("이미지 업로드 중...");
    let failed = false;

    for (const job of jobs) {
      try {
        const dataUrl = await compressToWebpDataUrl(await job.pending);
        const imageId = await saveSharedImage(dataUrl);
        job.image.src = dataUrl;
        job.image.dataset.imageId = imageId;
        job.image.draggable = false;
        job.image.alt = "붙여넣은 이미지";
        job.image.title = "눌러서 크기 조절";
        job.image.classList.remove("uploading");
      } catch (error) {
        console.error(error);
        job.image.remove();
        failed = true;
      }
    }

    adoptingImages = false;
    content.dispatchEvent(new Event("input", { bubbles: true }));
    if (failed) setStatus("이미지 업로드 실패", "error");
    if (content.querySelector("img:not([data-image-id]):not(.uploading)")) adoptNativeImages();
  }

  const imageObserver = new MutationObserver(() => {
    if (handlingPaste) return;
    if (Date.now() < ignoreNativeUntil) {
      content.querySelectorAll("img:not([data-image-id])").forEach((image) => image.remove());
      return;
    }
    if (content.querySelector("img:not([data-image-id]):not(.uploading)")) adoptNativeImages();
  });
  imageObserver.observe(content, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["src"]
  });

  content.addEventListener("input", (event) => {
    if (event.inputType === "insertText" || event.inputType === "insertCompositionText") {
      urlTyping.noteInsert(event.data || "");
    } else if (
      event.inputType === "deleteContentBackward"
      || event.inputType === "deleteContentForward"
    ) {
      urlTyping.noteDelete();
    }

    if (
      !handlingPaste
      && Date.now() >= ignoreNativeUntil
      && content.querySelector("img:not([data-image-id]):not(.uploading)")
    ) {
      adoptNativeImages();
    }
    if (adoptingImages || content.querySelector("img:not([data-image-id])")) return;

    lastLocalInput = Date.now();
    saveLocalMemo();
    if (durableKind) saveDurableMemo();
    else scheduleSave(`memo-${index}-content`, getEditorValue(content));
  });

  content.addEventListener("pointerdown", (event) => {
    if (!event.target.matches?.("img[data-image-id]")) return;
    const image = event.target;
    selectInlineImage(image);
    const rect = image.getBoundingClientRect();
    const isResizeCorner = rect.right - event.clientX <= 28
      && rect.bottom - event.clientY <= 28;
    if (!isResizeCorner) return;

    event.preventDefault();
    image.classList.add("selected", "resizing");
    image.setPointerCapture(event.pointerId);
    resizeState = {
      image,
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: rect.width
    };
  });

  content.addEventListener("pointermove", (event) => {
    if (!resizeState || resizeState.pointerId !== event.pointerId) return;
    const maxWidth = content.clientWidth;
    const width = Math.min(
      maxWidth,
      Math.max(80, resizeState.startWidth + event.clientX - resizeState.startX)
    );
    const percent = Math.round((width / maxWidth) * 1000) / 10;
    resizeState.image.dataset.width = String(percent);
    resizeState.image.style.width = `${percent}%`;
  });

  function finishResize(event) {
    if (!resizeState || resizeState.pointerId !== event.pointerId) return;
    resizeState.image.classList.remove("resizing");
    resizeState.image.releasePointerCapture?.(event.pointerId);
    resizeState = null;
    content.dispatchEvent(new Event("input", { bubbles: true }));
    setStatus("이미지 크기 저장됨", "connected");
  }

  content.addEventListener("pointerup", finishResize);
  content.addEventListener("pointercancel", finishResize);

  content.addEventListener("dblclick", (event) => {
    if (!event.target.matches("img[data-image-id]")) return;
    event.target.removeAttribute("data-width");
    event.target.style.removeProperty("width");
    content.dispatchEvent(new Event("input", { bubbles: true }));
  });

  content.addEventListener("keydown", (event) => {
    if (!event.isComposing && (event.key === " " || event.key === "Enter") && urlTyping.caretIsAtTypedEnd()) {
      urlTyping.commit(true);
    }

    const selectedImage = content.querySelector("img.selected");
    if (!selectedImage || !["Backspace", "Delete"].includes(event.key)) return;
    event.preventDefault();
    selectedImage.remove();
    if (selectedInlineImage === selectedImage) clearSelectedImage();
    content.dispatchEvent(new Event("input", { bubbles: true }));
  });

  function scheduleAdopt() {
    [40, 180, 700].forEach((delay) => {
      setTimeout(() => {
        if (handlingPaste || Date.now() < ignoreNativeUntil) return;
        adoptNativeImages();
      }, delay);
    });
  }

  function onBeforeInput(event) {
    if (event.inputType !== "insertFromPaste") return;
    if (editorForPasteEvent(event) !== content) return;
    if (performance.now() - lastImagePaste < 700) {
      event.preventDefault();
      return;
    }

    const pending = snapshotClipboardImages(event.dataTransfer);
    if (!pending.reliable) return;
    lastImagePaste = performance.now();
    event.preventDefault();
    consumeClipboardImages(editorRange(), pending);
  }

  function onPaste(event) {
    if (editorForPasteEvent(event) !== content) return;
    if (performance.now() - lastImagePaste < 700) {
      event.preventDefault();
      return;
    }

    const clipboard = event.clipboardData;
    const pending = snapshotClipboardImages(clipboard);
    const text = readClipboardText(clipboard, "text/plain");
    const html = readClipboardText(clipboard, "text/html");
    const imageHint = clipboardMayContainImage(clipboard, html) || pending.length > 0;

    if (pending.reliable) {
      lastImagePaste = performance.now();
      event.preventDefault();
      consumeClipboardImages(editorRange(), pending);
      return;
    }

    if (imageHint) {
      lastImagePaste = performance.now();
      if (pending.length) consumeClipboardImages(editorRange(), pending);
      scheduleAdopt();
      return;
    }

    if (text) {
      event.preventDefault();
      urlTyping.reset();
      insertPlainText(content, text);
    }
  }

  content.addEventListener("click", (event) => {
    if (event.button !== 0 || event.shiftKey) return;
    const anchor = event.target.closest?.("a");
    if (!anchor || !content.contains(anchor)) return;
    const href = safeHref(anchor.getAttribute("href") || "");
    if (!href) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    event.preventDefault();
    window.open(href, "_blank", "noopener,noreferrer");
  });

  content.addEventListener("blur", () => {
    if (!urlTyping.commit(false)) return;
    content.dispatchEvent(new Event("input", { bubbles: true }));
  });

  content.addEventListener("beforeinput", onBeforeInput);
  content.addEventListener("paste", onPaste);
  document.addEventListener("beforeinput", (event) => {
    if (event.target?.closest?.(".memo-content")) return;
    onBeforeInput(event);
  });
  document.addEventListener("paste", (event) => {
    if (event.target?.closest?.(".memo-content")) return;
    onPaste(event);
  });

  if (!photoInput) return;

  if (durableKind === "people" && durableNote?.photo) {
    writeStoredPhoto(index, durableNote.photo);
  }
  if (!readStoredPhoto(index) && defaultPhotos[index]) {
    writeStoredPhoto(index, defaultPhotos[index]);
  }
  const savedPhoto = usablePhoto(readStoredPhoto(index), index);
  bindPhotoFallback(photoPreview, photoPicker, index);
  renderPhoto(photoPicker, photoPreview, savedPhoto, index);
  if (memo.classList.contains("person-memo")) {
    let pendingOpen = 0;
    photoPicker.tabIndex = 0;
    photoPicker.setAttribute("role", "button");
    photoPicker.setAttribute("aria-pressed", "false");
    photoPicker.addEventListener("click", (event) => {
      event.preventDefault();
      clearTimeout(pendingOpen);
      if (event.detail > 1) {
        photoInput.click();
        return;
      }
      pendingOpen = setTimeout(() => openPerson(memo), 220);
    });
    photoPicker.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      openPerson(memo);
    });
  }

  if (!durableKind) registerBinding(`memo-${index}-photo`, {
    get: () => readStoredPhoto(index),
    set: (value) => {
      writeStoredPhoto(index, value);
      renderPhoto(photoPicker, photoPreview, value, index);
    }
  });

  photoInput.addEventListener("change", async () => {
    const file = photoInput.files?.[0];
    if (!file) return;

    try {
      setStatus("사진 처리 중...");
      const photo = await compressPhoto(file);
      writeStoredPhoto(index, photo);
      renderPhoto(photoPicker, photoPreview, photo, index);
      if (durableKind) saveDurableMemo();
      else scheduleSave(`memo-${index}-photo`, photo);
    } catch (error) {
      console.error(error);
      setStatus("사진 처리 실패", "error");
    } finally {
      photoInput.value = "";
    }
  });
});

async function connectFirebase() {
  if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("REPLACE_")) {
    setStatus("Firebase 설정 필요", "error");
    return;
  }

  try {
    await loadFirebaseApi();
    const app = initializeApp(firebaseConfig);
    const auth = getAuth(app);
    const db = getFirestore(app);
    const credential = await signInAnonymously(auth);
    const imagesRef = collection(db, "boards", boardId, "images");

    saveSharedImage = async (dataUrl) => {
      const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      await setDoc(doc(imagesRef, id), {
        dataUrl,
        createdAt: serverTimestamp(),
        createdBy: credential.user.uid
      });
      imageCache.set(id, dataUrl);
      return id;
    };

    deleteSharedImage = async (imageId) => {
      try {
        await deleteDoc(doc(imagesRef, imageId));
        imageCache.delete(imageId);
      } catch (error) {
        if (error?.code !== "permission-denied") console.error(error);
      }
    };

    const expiredImageIds = new Set();

    onSnapshot(imagesRef, (snapshot) => {
      for (const change of snapshot.docChanges()) {
        if (change.type === "removed") {
          imageCache.delete(change.doc.id);
          if (selectedInlineImage?.dataset.imageId === change.doc.id) clearSelectedImage();
          const createdAt = change.doc.data()?.createdAt?.toMillis?.();
          const expired = expiredImageIds.delete(change.doc.id) || imageIsExpired(createdAt);
          if (!expired || durableNoteUsesImage(change.doc.id)) continue;
          const editors = new Set();
          document.querySelectorAll(`img[data-image-id="${CSS.escape(change.doc.id)}"]`)
            .forEach((image) => {
              const editor = image.closest(".memo-content");
              image.remove();
              if (editor) editors.add(editor);
            });
          editors.forEach((editor) => editor.dispatchEvent(new Event("input", { bubbles: true })));
        } else {
          const imageData = change.doc.data();
          const createdAt = imageData.createdAt?.toMillis?.();
          if (imageIsExpired(createdAt) && !durableNoteUsesImage(change.doc.id)) {
            expiredImageIds.add(change.doc.id);
            deleteSharedImage(change.doc.id);
          }
          const dataUrl = String(imageData.dataUrl || "");
          if (dataUrl) imageCache.set(change.doc.id, dataUrl);
          else imageCache.delete(change.doc.id);
        }
      }
      hydrateEditorImages();
    }, (error) => {
      console.error(error);
      setStatus("공유 이미지 연결 오류", "error");
    });

    writeRemote = async (fieldId, value) => {
      const fieldRef = doc(db, "boards", boardId, "fields", fieldId);
      let rejected = null;
      await runTransaction(db, async (transaction) => {
        rejected = null;
        const current = await transaction.get(fieldRef);
        if (current.exists()) {
          const remote = String(current.data().value ?? "");
          const seen = lastSeenValue.get(fieldId);
          if (seen !== undefined && remote !== seen) {
            rejected = remote;
            return;
          }
        } else if (expiringFieldIds.has(fieldId) && lastSeenValue.get(fieldId)) {
          rejected = "";
          return;
        }
        transaction.set(fieldRef, {
          value,
          updatedAt: serverTimestamp(),
          updatedBy: credential.user.uid
        });
      });
      if (rejected !== null) {
        clearTimeout(timers.get(fieldId));
        lastSeenValue.set(fieldId, rejected);
        bindings.get(fieldId)?.set(rejected, { force: true });
        setStatus("최신 메모를 유지함", "connected");
        return;
      }
      lastSeenValue.set(fieldId, value);
    };

    for (const [fieldId, binding] of bindings) {
      const fieldRef = doc(db, "boards", boardId, "fields", fieldId);
      let initialized = false;

      onSnapshot(fieldRef, async (snapshot) => {
        clearTimeout(timers.get(fieldId));
        remoteReady.add(fieldId);
        if (snapshot.exists()) {
          initialized = true;
          const fieldData = snapshot.data();
          const value = String(fieldData.value ?? "");
          const firstLoad = !lastSeenValue.has(fieldId);
          const applied = binding.set(value, { force: firstLoad }) !== false;
          if (applied) lastSeenValue.set(fieldId, value);
        } else if (!initialized) {
          initialized = true;
          if (expiringFieldIds.has(fieldId)) {
            lastSeenValue.set(fieldId, "");
            binding.set("");
          } else {
            const localValue = binding.get();
            lastSeenValue.set(fieldId, "");
            if (localValue) await writeRemote(fieldId, localValue);
          }
        } else if (!expiringFieldIds.has(fieldId)) {
          lastSeenValue.set(fieldId, "");
          binding.set("");
        }
      }, (error) => {
        console.error(error);
        setStatus("실시간 연결 오류", "error");
      });
    }

    startFinanceSalesSync?.(db, credential.user.uid);
    startDurableNotesSync?.(db, credential.user.uid);
    setStatus("실시간 공유 연결됨", "connected");
  } catch (error) {
    console.error(error);
    setStatus("Firebase 연결 실패", "error");
  }
}

setupProjectIcons();
setupFinanceRanking();
setupDayPopups();
connectFirebase();

function setupProjectIcons() {
  const board = document.getElementById("project-icons");
  const host = document.querySelector('.memo[data-memo="0"]');
  if (!board || !host) return;

  const orderKey = "project-icon-order";
  let dragId = "";
  let suppressClick = false;

  board.querySelectorAll(".project-icon img").forEach((img) => {
    img.addEventListener("error", () => {
      if (img.dataset.retried === "1") return;
      img.dataset.retried = "1";
      const src = img.getAttribute("src") || "";
      if (!src) return;
      img.src = `${src}${src.includes("?") ? "&" : "?"}retry=1`;
    });
  });

  function iconIds() {
    return [...board.querySelectorAll(".project-icon")].map((icon) => icon.dataset.project);
  }

  function applyOrder(raw) {
    let parsed = [];
    try {
      parsed = JSON.parse(raw || "[]");
    } catch {
      parsed = [];
    }
    const known = iconIds();
    const saved = Array.isArray(parsed) ? parsed : [];
    const ordered = [
      ...saved.filter((id) => known.includes(id)),
      ...known.filter((id) => !saved.includes(id))
    ];
    ordered.forEach((id) => {
      const icon = board.querySelector(`.project-icon[data-project="${id}"]`);
      if (icon) board.append(icon);
    });
  }

  function currentOrder() {
    return JSON.stringify(iconIds());
  }

  function openProject(id) {
    const panel = host.querySelector(`.project-memo[data-memo="${id}"]`);
    if (!panel) return;
    const open = !panel.classList.contains("is-open");
    host.classList.toggle("project-open", open);
    host.querySelectorAll(".project-memo").forEach((memo) => {
      memo.classList.toggle("is-open", open && memo === panel);
    });
    board.querySelectorAll(".project-icon").forEach((icon) => {
      const selected = open && icon.dataset.project === id;
      icon.classList.toggle("is-open", selected);
      icon.setAttribute("aria-pressed", String(selected));
    });
  }

  applyOrder(localStorage.getItem(orderKey) || "");

  registerBinding("project-icon-order", {
    get: () => currentOrder(),
    set: (value) => {
      applyOrder(value);
      localStorage.setItem(orderKey, currentOrder());
      return true;
    }
  });

  board.addEventListener("dragstart", (event) => {
    const icon = event.target.closest(".project-icon");
    if (!icon) return;
    dragId = icon.dataset.project;
    suppressClick = true;
    icon.classList.add("is-dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", dragId);
  });

  board.addEventListener("dragend", () => {
    board.querySelectorAll(".project-icon").forEach((icon) => icon.classList.remove("is-dragging"));
    dragId = "";
    setTimeout(() => {
      suppressClick = false;
    }, 0);
  });

  board.addEventListener("dragover", (event) => {
    event.preventDefault();
    const over = event.target.closest(".project-icon");
    const dragging = board.querySelector(`.project-icon[data-project="${dragId}"]`);
    if (!over || !dragging || over === dragging) return;
    const rect = over.getBoundingClientRect();
    const before = event.clientX < rect.left + rect.width / 2;
    board.insertBefore(dragging, before ? over : over.nextSibling);
  });

  board.addEventListener("drop", (event) => {
    event.preventDefault();
    localStorage.setItem(orderKey, currentOrder());
    scheduleSave("project-icon-order", currentOrder());
  });

  board.addEventListener("click", (event) => {
    if (suppressClick) return;
    const icon = event.target.closest(".project-icon");
    if (!icon) return;
    openProject(icon.dataset.project);
  });
}

function setupFinanceRanking() {
  const chart = document.getElementById("sales-chart");
  const svg = document.getElementById("sales-chart-svg");
  const scroller = document.getElementById("sales-chart-scroll");
  const yAxis = document.getElementById("sales-chart-y");
  const legend = document.getElementById("sales-legend");
  const openButton = document.getElementById("sales-open");
  const editor = document.getElementById("sales-editor");
  const form = document.getElementById("sales-form");
  const closeButton = document.getElementById("sales-editor-close");
  if (!chart || !svg || !scroller || !form) return;

  const storageKey = "nap-finance-monthly-sales";
  const legacyStorageKey = "finance-monthly-sales";
  const legacyFieldId = "finance-monthly-sales";
  const projects = [
    { id: "yeosu", name: "여수명가", color: "#00e85c" },
    { id: "gag", name: "Napkins Gag", color: "#3b6dff" },
    { id: "music", name: "Napkins Music", color: "#ff8c00" },
    { id: "dosie", name: "Dosie", color: "#9900ff" }
  ];
  const hiddenIds = ["nibural"];
  const storedIds = [...projects.map((project) => project.id), ...hiddenIds];
  const visibleCount = 6;
  const chartHeight = 220;
  const padTop = 12;
  const padBottom = 28;
  let monthWidth = 64;
  let salesRecord = loadSalesRecord();
  let months = readMonths(salesRecord.value);
  let drag = null;
  let userDragged = false;
  let salesDb = null;
  let salesUid = "";
  let salesWriteTimer = 0;
  let salesWriting = false;
  let salesSeeded = false;

  localStorage.removeItem("finance-sales");

  legend.replaceChildren();
  projects.forEach((project) => {
    const item = document.createElement("li");
    const swatch = document.createElement("i");
    swatch.style.background = project.color;
    item.append(swatch, document.createTextNode(project.name));
    legend.append(item);
  });

  function readMonths(raw) {
    let parsed = {};
    try {
      parsed = JSON.parse(raw || "{}");
    } catch {
      parsed = {};
    }
    const next = {};
    Object.entries(parsed || {}).forEach(([month, values]) => {
      if (!/^\d{4}-\d{2}$/.test(month) || !values || typeof values !== "object") return;
      next[month] = {};
      storedIds.forEach((id) => {
        const value = Number(values[id]);
        next[month][id] = Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
      });
    });
    return next;
  }

  function currentValue() {
    return JSON.stringify(months);
  }

  function parseAmount(value) {
    const digits = String(value || "").replace(/[^\d]/g, "");
    if (!digits) return 0;
    return Math.min(Number(digits), 999999999999);
  }

  function formatTick(value) {
    if (value >= 100000000) return `${Math.round(value / 100000000)}억`;
    if (value >= 10000) return `${Math.round(value / 10000)}만`;
    return value.toLocaleString("ko-KR");
  }

  function monthKeys() {
    const start = "2026-09";
    const end = "2027-12";
    const keys = [];
    let [y, m] = start.split("-").map(Number);
    const [endY, endM] = end.split("-").map(Number);
    while (y < endY || (y === endY && m <= endM)) {
      keys.push(`${y}-${String(m).padStart(2, "0")}`);
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
    }
    return keys;
  }

  function amountAt(month, id) {
    return months[month]?.[id] || 0;
  }

  function shiftMonth(month, delta) {
    let [year, mon] = month.split("-").map(Number);
    mon += delta;
    while (mon > 12) {
      mon -= 12;
      year += 1;
    }
    while (mon < 1) {
      mon += 12;
      year -= 1;
    }
    return `${year}-${String(mon).padStart(2, "0")}`;
  }

  function valuesOf(month) {
    const values = {};
    storedIds.forEach((id) => {
      values[id] = months[month]?.[id] || 0;
    });
    return values;
  }

  function sameValues(left, right) {
    return storedIds.every((id) => (left?.[id] || 0) === (right?.[id] || 0));
  }

  function carriedValues(month) {
    const keys = Object.keys(months).filter((key) => key < month).sort();
    const previous = keys[keys.length - 1];
    return previous ? valuesOf(previous) : valuesOf("");
  }

  function isBlank(values) {
    return storedIds.every((id) => (values?.[id] || 0) === 0);
  }

  function currentMonthKey() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "2-digit"
    }).format(new Date()).slice(0, 7);
  }

  function defaultStartIndex(keys) {
    const current = currentMonthKey();
    let currentIndex = keys.indexOf(current);
    if (currentIndex < 0) currentIndex = current < keys[0] ? 0 : keys.length - 1;
    const start = currentIndex - 2;
    const maxStart = Math.max(0, keys.length - visibleCount);
    return Math.min(Math.max(start, 0), maxStart);
  }

  function measureMonthWidth() {
    monthWidth = (scroller.clientWidth || 280) / visibleCount;
  }

  function placeDefaultView() {
    scroller.scrollLeft = defaultStartIndex(monthKeys()) * monthWidth;
  }

  function render() {
    const keys = monthKeys();
    measureMonthWidth();
    const width = keys.length * monthWidth;
    const plotHeight = chartHeight - padTop - padBottom;
    const max = Math.max(0, ...keys.flatMap((month) => projects.map((project) => amountAt(month, project.id))));
    const scaleMax = max || 1;
    svg.setAttribute("viewBox", `0 0 ${width} ${chartHeight}`);
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(chartHeight));
    svg.replaceChildren();

    const ns = "http://www.w3.org/2000/svg";
    for (let step = 0; step <= 4; step += 1) {
      const y = padTop + (plotHeight * step) / 4;
      const line = document.createElementNS(ns, "line");
      line.setAttribute("x1", "0");
      line.setAttribute("x2", String(width));
      line.setAttribute("y1", String(y));
      line.setAttribute("y2", String(y));
      line.setAttribute("stroke", "#24303a");
      line.setAttribute("stroke-width", "1");
      svg.append(line);
    }

    keys.forEach((month, index) => {
      const x = index * monthWidth + monthWidth / 2;
      const label = document.createElementNS(ns, "text");
      label.setAttribute("x", String(x));
      label.setAttribute("y", String(chartHeight - 8));
      label.setAttribute("fill", "#8b97a3");
      label.setAttribute("font-size", "11");
      label.setAttribute("font-weight", "700");
      label.setAttribute("text-anchor", "middle");
      const [year, mon] = month.split("-");
      label.textContent = mon === "01" || index === 0 ? `${year.slice(2)}.${mon}` : `${Number(mon)}월`;
      svg.append(label);
    });

    projects.forEach((project) => {
      const entered = keys
        .map((month, index) => ({ month, index }))
        .filter(({ month }) => months[month]);
      const points = entered.map(({ month, index }) => {
        const x = index * monthWidth + monthWidth / 2;
        const y = padTop + plotHeight - (amountAt(month, project.id) / scaleMax) * plotHeight;
        return `${x},${y}`;
      });
      if (points.length === 1) {
        const [x, y] = points[0].split(",").map(Number);
        const line = document.createElementNS(ns, "line");
        line.setAttribute("x1", String(x - 8));
        line.setAttribute("x2", String(x + 8));
        line.setAttribute("y1", String(y));
        line.setAttribute("y2", String(y));
        line.setAttribute("stroke", project.color);
        line.setAttribute("stroke-width", "2.5");
        line.setAttribute("stroke-linecap", "round");
        svg.append(line);
      } else if (points.length > 1) {
        const line = document.createElementNS(ns, "polyline");
        line.setAttribute("points", points.join(" "));
        line.setAttribute("fill", "none");
        line.setAttribute("stroke", project.color);
        line.setAttribute("stroke-width", "2.5");
        line.setAttribute("stroke-linejoin", "round");
        line.setAttribute("stroke-linecap", "round");
        svg.append(line);
      }
    });

    yAxis.replaceChildren();
    for (let step = 4; step >= 0; step -= 1) {
      const tick = document.createElement("span");
      tick.textContent = max ? formatTick(Math.round((max * step) / 4)) : "0";
      yAxis.append(tick);
    }
  }

  function fillForm(month) {
    form.elements.month.value = month;
    const source = months[month] ? valuesOf(month) : carriedValues(month);
    projects.forEach((project) => {
      const value = source[project.id] || 0;
      form.elements[project.id].value = value ? String(value) : "";
    });
  }

  function openEditor() {
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    fillForm(months[month] ? month : month);
    editor.hidden = false;
    form.elements.month.focus();
  }

  function emptySalesRecord() {
    return { revision: 0, syncedRevision: 0, updatedAt: 0, pending: false, value: "{}" };
  }

  function parseSalesRecord(raw) {
    try {
      const parsed = JSON.parse(raw || "null");
      if (!parsed || typeof parsed !== "object") return null;
      const value = typeof parsed.value === "string" ? parsed.value : "";
      if (!value) return null;
      return {
        revision: Math.max(0, Math.round(Number(parsed.revision) || 0)),
        syncedRevision: Math.max(0, Math.round(Number(parsed.syncedRevision) || 0)),
        updatedAt: Math.max(0, Number(parsed.updatedAt) || 0),
        pending: Boolean(parsed.pending),
        value
      };
    } catch {
      return null;
    }
  }

  function loadSalesRecord() {
    const saved = parseSalesRecord(localStorage.getItem(storageKey));
    if (saved) return saved;
    const legacy = localStorage.getItem(legacyStorageKey);
    if (legacy) {
      const migrated = {
        revision: 1,
        syncedRevision: 0,
        updatedAt: Date.now(),
        pending: true,
        value: JSON.stringify(readMonths(legacy))
      };
      localStorage.setItem(storageKey, JSON.stringify(migrated));
      return migrated;
    }
    return emptySalesRecord();
  }

  function writeSalesRecord(next) {
    salesRecord = next;
    localStorage.setItem(storageKey, JSON.stringify(next));
  }

  function applySalesValue(value) {
    months = readMonths(value);
    const leftMonth = monthWidth ? scroller.scrollLeft / monthWidth : 0;
    render();
    if (userDragged) scroller.scrollLeft = leftMonth * monthWidth;
    else placeDefaultView();
  }

  function mergeSalesValues(baseRaw, overlayRaw) {
    const merged = readMonths(baseRaw);
    const overlay = readMonths(overlayRaw);
    Object.keys(overlay).forEach((month) => {
      merged[month] = overlay[month];
    });
    return JSON.stringify(merged);
  }

  function salesRichness(raw) {
    const parsed = readMonths(raw);
    return Object.keys(parsed).length;
  }

  function saveMonths() {
    const value = currentValue();
    writeSalesRecord({
      revision: salesRecord.revision + 1,
      syncedRevision: salesRecord.syncedRevision,
      updatedAt: Date.now(),
      pending: true,
      value
    });
    queueSalesWrite();
  }

  function queueSalesWrite() {
    if (!salesDb || !salesUid) return;
    clearTimeout(salesWriteTimer);
    salesWriteTimer = setTimeout(() => {
      flushSalesWrite();
    }, 200);
  }

  async function flushSalesWrite() {
    if (!salesDb || !salesUid || salesWriting || !salesRecord.pending) return;
    salesWriting = true;
    const outgoing = { ...salesRecord };
    setStatus("매출 저장 중...");
    try {
      const salesRef = doc(salesDb, "boards", boardId, "finance", "monthly-sales");
      let saved = null;
      await runTransaction(salesDb, async (transaction) => {
        const snapshot = await transaction.get(salesRef);
        const remoteRevision = snapshot.exists() ? Math.max(0, Math.round(Number(snapshot.data().revision) || 0)) : 0;
        const remoteValue = snapshot.exists() ? String(snapshot.data().value ?? "") : "";
        let nextValue = outgoing.value;
        if (snapshot.exists() && remoteRevision > outgoing.syncedRevision && remoteValue !== outgoing.value) {
          nextValue = mergeSalesValues(remoteValue, outgoing.value);
        }
        const nextRevision = Math.max(outgoing.revision, remoteRevision + 1);
        transaction.set(salesRef, {
          value: nextValue,
          revision: nextRevision,
          updatedAt: serverTimestamp(),
          updatedBy: salesUid
        });
        saved = { value: nextValue, revision: nextRevision };
      });
      if (saved && salesRecord.updatedAt === outgoing.updatedAt && (salesRecord.value === outgoing.value || salesRecord.value === saved.value)) {
        writeSalesRecord({
          revision: saved.revision,
          syncedRevision: saved.revision,
          updatedAt: outgoing.updatedAt,
          pending: false,
          value: saved.value
        });
        if (saved.value !== outgoing.value) applySalesValue(saved.value);
        setStatus("매출 저장됨", "connected");
      } else if (salesRecord.pending) {
        queueSalesWrite();
      } else if (saved) {
        setStatus("매출 저장됨", "connected");
      }
    } catch (error) {
      console.error(error);
      setStatus("매출 저장 실패", "error");
      salesWriteTimer = setTimeout(() => {
        flushSalesWrite();
      }, 2000);
    } finally {
      salesWriting = false;
    }
  }

  async function seedSalesDocument() {
    if (!salesDb || !salesUid || salesSeeded) return;
    salesSeeded = true;
    const salesRef = doc(salesDb, "boards", boardId, "finance", "monthly-sales");
    const legacyRef = doc(salesDb, "boards", boardId, "fields", legacyFieldId);
    await runTransaction(salesDb, async (transaction) => {
      const current = await transaction.get(salesRef);
      if (current.exists()) return;
      const legacy = await transaction.get(legacyRef);
      const legacyValue = legacy.exists() ? String(legacy.data().value ?? "") : "";
      const localValue = salesRecord.value;
      let value = legacyValue || localValue || "{}";
      if (salesRichness(localValue) || salesRichness(legacyValue)) {
        value = mergeSalesValues(legacyValue, localValue);
      }
      transaction.set(salesRef, {
        value: JSON.stringify(readMonths(value)),
        revision: 1,
        updatedAt: serverTimestamp(),
        updatedBy: salesUid
      });
    });
  }

  function acceptRemoteSales(remote) {
    const remoteRevision = Math.max(0, Math.round(Number(remote.revision) || 0));
    const remoteValue = String(remote.value ?? "");
    if (salesRecord.pending) {
      if (remoteValue === salesRecord.value && remoteRevision >= salesRecord.revision) {
        writeSalesRecord({
          revision: remoteRevision,
          syncedRevision: remoteRevision,
          updatedAt: salesRecord.updatedAt,
          pending: false,
          value: salesRecord.value
        });
      }
      return;
    }
    if (remoteRevision < salesRecord.revision) {
      writeSalesRecord({ ...salesRecord, pending: true });
      queueSalesWrite();
      return;
    }
    if (remoteRevision === salesRecord.revision && remoteValue === salesRecord.value) {
      writeSalesRecord({ ...salesRecord, syncedRevision: remoteRevision });
      return;
    }
    if (remoteRevision > salesRecord.revision) {
      const normalized = JSON.stringify(readMonths(remoteValue));
      writeSalesRecord({
        revision: remoteRevision,
        syncedRevision: remoteRevision,
        updatedAt: Date.now(),
        pending: false,
        value: normalized
      });
      applySalesValue(normalized);
      return;
    }
    if (remoteValue !== salesRecord.value) {
      writeSalesRecord({ ...salesRecord, pending: true });
      queueSalesWrite();
    }
  }

  startFinanceSalesSync = (db, uid) => {
    salesDb = db;
    salesUid = uid;
    const salesRef = doc(db, "boards", boardId, "finance", "monthly-sales");
    onSnapshot(salesRef, (snapshot) => {
      if (!snapshot.exists()) {
        seedSalesDocument().catch((error) => {
          salesSeeded = false;
          console.error(error);
          setStatus("매출 저장 실패", "error");
        });
        return;
      }
      acceptRemoteSales(snapshot.data());
      if (salesRecord.pending) queueSalesWrite();
    }, (error) => {
      console.error(error);
      setStatus("매출 연결 오류", "error");
    });
    if (salesRecord.pending) queueSalesWrite();
  };

  openButton.addEventListener("click", openEditor);
  closeButton.addEventListener("click", () => {
    editor.hidden = true;
  });
  editor.addEventListener("click", (event) => {
    if (event.target === editor) editor.hidden = true;
  });
  form.elements.month.addEventListener("change", () => {
    fillForm(form.elements.month.value);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const month = form.elements.month.value;
    if (!/^\d{4}-\d{2}$/.test(month)) return;
    const next = {};
    projects.forEach((project) => {
      next[project.id] = parseAmount(form.elements[project.id].value);
    });
    const kept = months[month] ? valuesOf(month) : carriedValues(month);
    hiddenIds.forEach((id) => {
      next[id] = kept[id] || 0;
    });
    const previous = months[month] ? valuesOf(month) : carriedValues(month);
    const nextMonth = shiftMonth(month, 1);
    const following = months[nextMonth];
    const followingWasCarry = !following || sameValues(following, previous);
    if (isBlank(next)) delete months[month];
    else months[month] = next;
    if (followingWasCarry) {
      if (isBlank(next)) delete months[nextMonth];
      else months[nextMonth] = { ...next };
    }
    saveMonths();
    render();
    editor.hidden = true;
    const index = monthKeys().indexOf(month);
    if (index >= 0) {
      scroller.scrollLeft = Math.max(0, index * monthWidth - 24);
      userDragged = true;
    }
  });

  scroller.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    drag = { x: event.clientX, left: scroller.scrollLeft };
    scroller.setPointerCapture(event.pointerId);
    scroller.classList.add("is-dragging");
  });
  scroller.addEventListener("pointermove", (event) => {
    if (!drag) return;
    scroller.scrollLeft = drag.left - (event.clientX - drag.x);
    userDragged = true;
  });
  function endDrag() {
    drag = null;
    scroller.classList.remove("is-dragging");
  }
  scroller.addEventListener("pointerup", endDrag);
  scroller.addEventListener("pointercancel", endDrag);

  render();
  placeDefaultView();
  new ResizeObserver(() => {
    const leftMonth = monthWidth ? scroller.scrollLeft / monthWidth : 0;
    render();
    if (userDragged) scroller.scrollLeft = leftMonth * monthWidth;
    else placeDefaultView();
  }).observe(scroller);
  window.addEventListener("pagehide", () => {
    if (salesRecord.pending) flushSalesWrite();
  });
}

function setupDayPopups() {
  const fieldId = "day-popups";
  const openButton = document.getElementById("day-open");
  const editor = document.getElementById("day-editor");
  const mobileVisit = document.getElementById("day-mobile");
  const mobileBody = document.getElementById("day-mobile-body");
  let mobileQueue = [];
  const form = document.getElementById("day-form");
  const peopleBox = document.getElementById("day-people");
  const savedList = document.getElementById("day-saved");
  const formNote = document.getElementById("day-form-note");
  const addButton = document.getElementById("day-add");
  let items = [];
  let selectedPerson = "1";
  const openedWindows = new Map();
  const launchedIds = new Set();

  function seoulToday() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date());
  }

  function dayNumber(start) {
    const today = Date.parse(`${seoulToday()}T00:00:00Z`);
    const from = Date.parse(`${start}T00:00:00Z`);
    if (!Number.isFinite(today) || !Number.isFinite(from)) return null;
    return Math.round((today - from) / 86400000) + 1;
  }

  function dayLabel(start) {
    const day = dayNumber(start);
    if (day === null) return { text: "", future: false };
    if (day < 1) return { text: `${1 - day}일 전입니다`, future: true };
    return { text: `${day}일차입니다`, future: false };
  }

  function readPerson(id) {
    const memo = document.querySelector(`.memo[data-memo="${id}"]`);
    const title = memo?.querySelector(".memo-title")?.value.trim() || "이름 없음";
    const picker = memo?.querySelector(".photo-picker");
    const preview = memo?.querySelector(".photo-preview");
    const src = picker?.classList.contains("has-photo") ? (preview?.src || "") : "";
    return {
      title,
      src,
      ring: Boolean(picker?.classList.contains("story-ring"))
    };
  }

  function normalize(raw) {
    let parsed;
    try {
      parsed = JSON.parse(raw || "[]");
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => {
      return item
        && people.includes(item.person)
        && typeof item.project === "string"
        && item.project.trim()
        && /^\d{4}-\d{2}-\d{2}$/.test(item.start || "")
        && dayNumber(item.start) !== null;
    }).slice(0, 12).map((item) => ({
      id: String(item.id || ""),
      person: item.person,
      project: item.project.trim().slice(0, 40),
      start: item.start
    }));
  }

  function paintAvatar(slot, personId) {
    const person = readPerson(personId);
    slot.classList.toggle("is-ring", person.ring);
    const image = slot.querySelector("img");
    if (person.src) {
      if (image) {
        if (image.src !== person.src) image.src = person.src;
      } else {
        slot.textContent = "";
        const nextImage = document.createElement("img");
        nextImage.alt = "";
        nextImage.src = person.src;
        slot.append(nextImage);
      }
    } else if (!image) {
      slot.textContent = person.title.slice(0, 1) || "·";
    }
    return person;
  }

  function renderPeople() {
    peopleBox.replaceChildren();
    people.forEach((id) => {
      const person = readPerson(id);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "day-person";
      button.setAttribute("aria-pressed", String(id === selectedPerson));
      const avatar = document.createElement("div");
      avatar.className = "day-avatar";
      avatar.dataset.person = id;
      paintAvatar(avatar, id);
      const name = document.createElement("span");
      name.textContent = person.title;
      button.append(avatar, name);
      button.addEventListener("click", () => {
        selectedPerson = id;
        renderPeople();
      });
      peopleBox.append(button);
    });
  }

  function renderSaved() {
    savedList.replaceChildren();
    items.forEach((item) => {
      const row = document.createElement("li");
      const avatar = document.createElement("div");
      avatar.className = "day-avatar";
      avatar.dataset.person = item.person;
      paintAvatar(avatar, item.person);
      const text = document.createElement("p");
      text.textContent = `${readPerson(item.person).title} · ${item.project}`;
      const count = document.createElement("span");
      const label = dayLabel(item.start);
      count.textContent = label.text;
      count.classList.toggle("is-future", label.future);
      text.append(count);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "day-remove";
      remove.textContent = "빼기";
      remove.addEventListener("click", () => {
        persist(items.filter((entry) => entry.id !== item.id));
      });
      row.append(avatar, text, remove);
      savedList.append(row);
    });
  }

  function refreshFaces() {
    if (!mobileVisit.hidden && mobileQueue[0]) renderMobileItem(mobileQueue[0]);
    if (editor.hidden) return;
    peopleBox.querySelectorAll(".day-avatar").forEach((avatar) => {
      const person = paintAvatar(avatar, avatar.dataset.person);
      const name = avatar.nextElementSibling;
      if (name) name.textContent = person.title;
    });
    savedList.querySelectorAll(".day-avatar").forEach((avatar) => paintAvatar(avatar, avatar.dataset.person));
  }

  function renderMobileItem(item) {
    const person = readPerson(item.person);
    mobileBody.replaceChildren();
    const avatar = document.createElement("div");
    avatar.className = "day-avatar";
    paintAvatar(avatar, item.person);
    const name = document.createElement("p");
    name.className = "day-mobile-name";
    name.textContent = person.title;
    const project = document.createElement("p");
    project.className = "day-mobile-project";
    project.textContent = item.project;
    const count = document.createElement("p");
    const label = dayLabel(item.start);
    count.className = label.future ? "day-mobile-count is-future" : "day-mobile-count";
    count.textContent = label.text;
    mobileBody.append(avatar, name, project, count);
  }

  function showNextMobile() {
    if (!mobileQueue.length) {
      mobileVisit.hidden = true;
      return;
    }
    renderMobileItem(mobileQueue[0]);
    mobileVisit.hidden = false;
  }

  function openDayWindows() {
    const pending = items.filter((item) => !launchedIds.has(item.id));
    if (!pending.length) return;
    if (window.matchMedia("(max-width: 900px)").matches) {
      pending.forEach((item) => launchedIds.add(item.id));
      mobileQueue = pending;
      showNextMobile();
      return;
    }
    const width = 380;
    const height = 560;
    const gap = 24;
    const columns = Math.max(1, Math.floor((window.screen.availWidth - gap) / (width + gap)));
    pending.forEach((item, index) => {
      const col = index % columns;
      const row = Math.floor(index / columns);
      const left = (window.screen.availLeft || 0) + gap + col * (width + gap);
      const top = (window.screen.availTop || 0) + gap + row * (height + gap);
      const win = window.open(
        `./popup.html?id=${encodeURIComponent(item.id)}&v=20261216f`,
        `nap-day-${item.id}`,
        `popup=yes,width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`
      );
      if (!win || win.closed) return;
      launchedIds.add(item.id);
      openedWindows.set(item.id, win);
    });
  }

  function closeRemovedWindows(next) {
    const ids = new Set(next.map((item) => item.id));
    for (const [id, win] of openedWindows) {
      if (ids.has(id)) continue;
      launchedIds.delete(id);
      openedWindows.delete(id);
      if (!win.closed) win.close();
    }
    mobileQueue = mobileQueue.filter((item) => ids.has(item.id));
    if (!mobileVisit.hidden) showNextMobile();
  }

  function persist(next) {
    if (!remoteReady.has(fieldId)) return;
    closeRemovedWindows(next);
    items = next;
    const value = JSON.stringify(items);
    localStorage.setItem(fieldId, value);
    scheduleSave(fieldId, value);
    renderSaved();
    openDayWindows();
  }

  function setReady(value) {
    items = normalize(value);
    addButton.disabled = !remoteReady.has(fieldId);
    formNote.hidden = remoteReady.has(fieldId);
    renderSaved();
    if (!editor.hidden) renderPeople();
    openDayWindows();
  }

  registerBinding(fieldId, {
    get: () => localStorage.getItem(fieldId) || "",
    set: (value) => {
      localStorage.setItem(fieldId, value || "");
      setReady(value);
      return true;
    }
  });

  const readyTimer = setInterval(() => {
    if (!remoteReady.has(fieldId)) return;
    clearInterval(readyTimer);
    addButton.disabled = false;
    formNote.hidden = true;
    if (!lastSeenValue.has(fieldId)) setReady(localStorage.getItem(fieldId) || "");
  }, 200);

  openButton.addEventListener("click", () => {
    if (!form.elements.start.value) form.elements.start.value = seoulToday();
    renderPeople();
    renderSaved();
    editor.hidden = false;
    form.elements.project.focus();
  });

  document.getElementById("day-editor-close").addEventListener("click", () => {
    editor.hidden = true;
  });

  document.getElementById("day-mobile-close").addEventListener("click", () => {
    mobileQueue.shift();
    showNextMobile();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!remoteReady.has(fieldId)) return;
    const project = form.elements.project.value.replace(/\s+/g, " ").trim().slice(0, 40);
    const start = form.elements.start.value;
    if (!project || dayNumber(start) === null) return;
    const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    persist([...items, { id, person: selectedPerson, project, start }]);
    form.elements.project.value = "";
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || editor.hidden) return;
    editor.hidden = true;
  });

  document.querySelectorAll(".person-memo .memo-title").forEach((input) => {
    input.addEventListener("input", refreshFaces);
  });

  const faceObserver = new MutationObserver(refreshFaces);
  document.querySelectorAll(".person-memo .photo-preview, .person-memo .photo-picker").forEach((node) => {
    faceObserver.observe(node, { attributes: true, attributeFilter: ["src", "class"] });
  });
}
