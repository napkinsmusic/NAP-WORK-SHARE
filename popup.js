import { initializeApp } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";
import { doc, getFirestore, onSnapshot } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { boardId, firebaseConfig } from "./firebase-config.js";
import { people } from "./people.js?v=20261224a";
import { defaultPhotos } from "./default-photos.js?v=20261224f";

const popupId = new URLSearchParams(location.search).get("id") || "";
const root = document.getElementById("popup");
let item = null;
let personTitle = "";
let personPhoto = "";
let watchedPerson = "";

document.getElementById("close").addEventListener("click", () => window.close());

function seoulToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function dayLabel(start) {
  const today = Date.parse(`${seoulToday()}T00:00:00Z`);
  const from = Date.parse(`${start}T00:00:00Z`);
  if (!Number.isFinite(today) || !Number.isFinite(from)) return { text: "", future: false };
  const day = Math.round((today - from) / 86400000) + 1;
  if (day < 1) return { text: `${1 - day}일 전입니다`, future: true };
  return { text: `${day}일차입니다`, future: false };
}

function readItem(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw || "[]");
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  return parsed.find((entry) => {
    return entry
      && entry.id === popupId
      && people.includes(entry.person)
      && typeof entry.project === "string"
      && entry.project.trim()
      && /^\d{4}-\d{2}-\d{2}$/.test(entry.start || "");
  }) || null;
}

function render() {
  root.replaceChildren();
  if (!item) {
    document.title = "작업 일차";
    const note = document.createElement("p");
    note.className = "note";
    note.textContent = "이 팝업은 없습니다";
    root.append(note);
    return;
  }

  const label = dayLabel(item.start);
  document.title = `${item.project} ${label.text}`.trim();
  const avatar = document.createElement("div");
  avatar.className = "avatar";
  const normalized = personTitle.trim().toLowerCase();
  avatar.classList.toggle("is-ring", normalized === "shimizu" || normalized === "시미즈");
  const photo = personPhoto.startsWith("data:image/")
    ? personPhoto
    : (defaultPhotos[item.person] || personPhoto);
  if (photo) {
    const image = document.createElement("img");
    image.alt = "";
    image.src = photo;
    image.addEventListener("error", () => {
      const fallback = defaultPhotos[item.person] || "";
      if (fallback && image.getAttribute("src") !== fallback) image.src = fallback;
    });
    avatar.append(image);
  } else {
    avatar.textContent = personTitle.trim().slice(0, 1) || "·";
  }
  const name = document.createElement("p");
  name.className = "name";
  name.textContent = personTitle.trim() || "이름 없음";
  const project = document.createElement("p");
  project.className = "project";
  project.textContent = item.project;
  const day = document.createElement("p");
  day.className = label.future ? "count is-future" : "count";
  day.textContent = label.text;
  root.append(avatar, name, project, day);
}

function watchPerson(database, personId) {
  if (watchedPerson === personId) return;
  watchedPerson = personId;
  onSnapshot(doc(database, "boards", boardId, "fields", `memo-${personId}-title`), (snapshot) => {
    personTitle = snapshot.exists() ? String(snapshot.data().value || "") : "";
    render();
  });
  onSnapshot(doc(database, "boards", boardId, "fields", `memo-${personId}-photo`), (snapshot) => {
    personPhoto = snapshot.exists() ? String(snapshot.data().value || "") : "";
    render();
  });
}

const app = initializeApp(firebaseConfig, "day-popup");
const db = getFirestore(app);
await signInAnonymously(getAuth(app));
onSnapshot(doc(db, "boards", boardId, "fields", "day-popups"), (snapshot) => {
  item = readItem(snapshot.exists() ? snapshot.data().value : "");
  if (item) watchPerson(db, item.person);
  render();
}, () => {
  root.replaceChildren();
  const note = document.createElement("p");
  note.className = "note";
  note.textContent = "팝업을 불러오지 못했습니다";
  root.append(note);
});
