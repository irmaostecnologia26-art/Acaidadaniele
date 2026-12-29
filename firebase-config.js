// Import the functions you need from the SDKs you need
import { initializeApp } from "firebase/app";
import { getAnalytics } from "firebase/analytics";
// TODO: Add SDKs for Firebase products that you want to use
// https://firebase.google.com/docs/web/setup#available-libraries

// Your web app's Firebase configuration
// For Firebase JS SDK v7.20.0 and later, measurementId is optional
const firebaseConfig = {
  apiKey: "AIzaSyAFUCVIIWuQN4ENQIyr2xi0byDBrAfW-fI",
  authDomain: "acaidadani-a309d.firebaseapp.com",
  databaseURL: "https://acaidadani-a309d-default-rtdb.firebaseio.com",
  projectId: "acaidadani-a309d",
  storageBucket: "acaidadani-a309d.firebasestorage.app",
  messagingSenderId: "268751671169",
  appId: "1:268751671169:web:7caa4d7a564c848a812280",
  measurementId: "G-XMJF2E4GBC"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
const analytics = getAnalytics(app);
