// Connects the store to Firebase (accounts + orders).
// Only loaded when online orders are switched on in the Store Editor.
// You normally never need to edit this file.

const V = "13.2.0";
const { initializeApp } = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`);
const A = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`);
const F = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`);

let auth, db;
let currentUser = null;

export function init(config) {
  const app = initializeApp({
    apiKey: config.apiKey,
    authDomain: config.authDomain,
    projectId: config.projectId,
    appId: config.appId,
  });
  auth = A.getAuth(app);
  db = F.getFirestore(app);
}

// cb(user | null) — user is { uid, email }
export function onUser(cb) {
  A.onAuthStateChanged(auth, (u) => {
    currentUser = u;
    cb(u ? { uid: u.uid, email: u.email } : null);
  });
}

export async function signUp(email, password, name) {
  const cred = await A.createUserWithEmailAndPassword(auth, email, password);
  if (name) await saveProfile({ name });
  return cred.user;
}

export const signIn = (email, password) => A.signInWithEmailAndPassword(auth, email, password);
export const signOut = () => A.signOut(auth);
export const resetPassword = (email) => A.sendPasswordResetEmail(auth, email);

export async function getProfile() {
  const snap = await F.getDoc(F.doc(db, "users", currentUser.uid));
  return snap.exists() ? snap.data() : {};
}

export async function saveProfile(data) {
  await F.setDoc(F.doc(db, "users", currentUser.uid), data, { merge: true });
}

// order = { name, address, notes, items:[{id,name,option,price,qty}], subtotal, currency_code, currency_symbol }
export async function createOrder(order) {
  const ref = await F.addDoc(F.collection(db, "orders"), {
    ...order,
    uid: currentUser.uid,
    email: currentUser.email,
    status: "pending",
    created: F.serverTimestamp(),
    updated: F.serverTimestamp(),
  });
  return ref.id;
}

export async function myOrders() {
  const q = F.query(F.collection(db, "orders"), F.where("uid", "==", currentUser.uid));
  const snap = await F.getDocs(q);
  const list = snap.docs.map((d) => {
    const o = d.data();
    return { ...o, id: d.id, created: o.created?.toDate?.() || null };
  });
  return list.sort((a, b) => (b.created || 0) - (a.created || 0));
}

export async function cancelOrder(id) {
  await F.updateDoc(F.doc(db, "orders", id), { status: "cancelled", updated: F.serverTimestamp() });
}

// ----- Owner only (admin page). The database rules refuse these for anyone else. -----
export async function allOrders() {
  const snap = await F.getDocs(F.collection(db, "orders"));
  const list = snap.docs.map((d) => {
    const o = d.data();
    return { ...o, id: d.id, created: o.created?.toDate?.() || null, updated: o.updated?.toDate?.() || null };
  });
  return list.sort((a, b) => (b.created || 0) - (a.created || 0));
}

export async function updateOrder(id, fields) {
  await F.updateDoc(F.doc(db, "orders", id), { ...fields, updated: F.serverTimestamp() });
}

export async function deleteOrder(id) {
  await F.deleteDoc(F.doc(db, "orders", id));
}

// Turns Firebase error codes into plain English
export function friendlyError(e) {
  const code = (e && e.code) || "";
  const map = {
    "auth/invalid-credential": "Wrong email or password.",
    "auth/wrong-password": "Wrong email or password.",
    "auth/user-not-found": "No account with that email.",
    "auth/email-already-in-use": "There's already an account with that email. Try signing in.",
    "auth/weak-password": "Please use a password with at least 6 characters.",
    "auth/invalid-email": "That email address doesn't look right.",
    "auth/too-many-requests": "Too many tries. Please wait a few minutes and try again.",
    "auth/network-request-failed": "Couldn't connect. Check your internet and try again.",
    "permission-denied": "The store isn't fully set up yet (database rules). Please contact the seller.",
  };
  return map[code] || (e && e.message) || "Something went wrong.";
}
