import React, { lazy } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Route, Routes, Navigate } from "react-router-dom";
import App from "./App";
const ChatPage = lazy(() => import("./pages/ChatPage"));
import GeneralChat from "./pages/GeneralChat";
import "./index.css";
import "./echo.css";
import "./studio.css";

const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const ProfilePage = lazy(() => import("./pages/ProfilePage"));
const ArchivePage = lazy(() => import("./pages/ArchivePage"));
const DialogsPage = lazy(() => import("./pages/DialogsPage"));
const BookmarksPage = lazy(() => import("./pages/BookmarksPage"));

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/" element={<App />}>
          <Route index element={<GeneralChat />} />
          <Route path="dialogs" element={<DialogsPage />} />
          <Route path="bookmarks" element={<BookmarksPage />} />
          <Route path="dialogs/:dialogId" element={<GeneralChat />} />
          <Route path="new" element={<ChatPage />} />
          <Route path="chats/:chatId" element={<ChatPage />} />
          <Route path="archive" element={<ArchivePage />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  </React.StrictMode>,
);
