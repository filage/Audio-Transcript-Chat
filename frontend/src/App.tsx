import { Link, Outlet, useLocation } from "react-router-dom";
import { Suspense, useEffect, useState } from "react";
import { AudioLines, Plus, Menu, X, MessagesSquare, Headphones } from "lucide-react";
import Sidebar from "./components/Sidebar";

type ThemeMode = "dark" | "light";

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem("theme");
    return saved === "dark" ? "dark" : "light";
  });
  const location = useLocation();
  const [openAt, setOpenAt] = useState("");
  const menuOpen = openAt === location.key;
  const pageName = location.pathname === "/dialogs" ? "История чатов" : location.pathname.startsWith("/dialogs/") ? "Общий чат" : location.pathname === "/archive" ? "Архив" : location.pathname === "/dashboard" ? "Статистика"
    : location.pathname === "/bookmarks" ? "Закладки" : location.pathname === "/profile" ? "Настройки" : location.pathname.startsWith("/chats/") ? "Запись" : location.pathname === "/new" ? "Новая запись" : "Общий чат";

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("theme", theme);
  }, [theme]);

  return (
    <div className="app-shell flex h-full w-full overflow-hidden">
      {menuOpen ? <button className="sidebar-backdrop" type="button" aria-label="Закрыть меню" onClick={() => setOpenAt("")} /> : null}
      <Sidebar open={menuOpen} theme={theme} onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))} />
      <main className="flex-1 min-w-0 flex flex-col min-h-0">
        <header className="desktop-header">
          {location.pathname === "/" || location.pathname.startsWith("/dialogs") ? <MessagesSquare size={19}/> : <Headphones size={19}/>}<span>{pageName}</span>
          <Link to="/new" className="workspace-primary ml-auto"><Plus size={17}/>Добавить запись</Link>
        </header>
        <header className="mobile-header">
          <button className="workspace-icon-button" onClick={() => setOpenAt(menuOpen ? "" : location.key)} type="button" aria-expanded={menuOpen} aria-controls="workspace-sidebar" aria-label={menuOpen ? "Закрыть меню" : "Открыть меню"}>{menuOpen ? <X size={20} /> : <Menu size={20} />}</button>
          <Link to="/" className="flex items-center gap-2 font-semibold"><AudioLines size={19} /> Эхо</Link>
          <Link to="/new" className="workspace-icon-button" aria-label="Добавить запись"><Plus size={19} /></Link>
        </header>
        <Suspense fallback={<p className="workspace-page workspace-muted" role="status">Загрузка…</p>}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  );
}
