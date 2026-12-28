import React, { Suspense, useContext, useEffect, useRef } from 'react';
import { HashRouter as Router, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ToastContainer, toast } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';

// General Components
import Navbar from './components/layout/Navbar';
import PrivateRoute from './components/routing/PrivateRoute';
import AISidebar from './components/AI/AISidebar';
import ServerStatusBanner from './components/layout/ServerStatusBanner';
import NotFound from './components/layout/NotFound';
import PageError from './components/layout/PageError';
import { Loading } from './components/layout/Friendly';
import { lazyPage } from './utils/lazyPage';

import { AppearanceProvider } from './appearance/AppearanceContext';

// Pages. The first one people see comes with the app, the others when they are opened
import HomePage from './pages/HomePage';

// Context and Socket
import AuthContext from './context/AuthContext';
import { socket } from './socket';

// Voice & video (Discord-style channels; the call survives page changes)
import VoiceProvider from './voice/VoiceProvider';
import VoiceOverlay from './components/voice/VoiceOverlay';

const LoginPage = lazyPage(() => import('./pages/LoginPage'));
const RegisterPage = lazyPage(() => import('./pages/RegisterPage'));
const DashboardPage = lazyPage(() => import('./pages/DashboardPage'));
const ProfilePage = lazyPage(() => import('./pages/ProfilePage'));
const RoomPage = lazyPage(() => import('./pages/RoomPage'));
const IDEPage = lazyPage(() => import('./pages/IDEPage'));
const AssessmentPage = lazyPage(() => import('./pages/AssessmentPage'));
const ForumPage = lazyPage(() => import('./pages/ForumPage'));
const GoogleCallbackPage = lazyPage(() => import('./pages/GoogleCallbackPage'));
const GalleryPage = lazyPage(() => import('./pages/GalleryPage'));
const BattlePage = lazyPage(() => import('./pages/BattlePage'));
const BattleJoin = lazyPage(() => import('./pages/BattlePage').then(m => ({ default: m.BattleJoin })));
const BattleArena = lazyPage(() => import('./pages/BattleArena'));
const FriendsPage = lazyPage(() => import('./pages/FriendsPage'));
const OpenAppPage = lazyPage(() => import('./pages/OpenAppPage'));
const AdminPage = lazyPage(() => import('./pages/AdminPage'));
const AppearancePage = lazyPage(() => import('./pages/AppearancePage'));

// We need an inner component to use the navigate hook inside the context of Router
const AppContent = () => {
  const { user, isAuthenticated, logout } = useContext(AuthContext);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // useNavigate() returns a new function on every route change; reading it through a ref keeps the
  // socket effect below from disconnecting/reconnecting on every navigation (which dropped calls)
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const userId = user?._id;

  // Socket.io Connection Logic
  useEffect(() => {
    if (isAuthenticated && userId) {
      // Connect socket when user logs in. The server identifies the user from the
      // JWT sent in the socket handshake (see socket.js).
      socket.connect();

      // Listen for notifications
      const handleNewNotification = (notification) => {
        const message = notification?.message;
        if (!message) return;
        toast.info(message, {
          position: "top-right",
          autoClose: 10000,
          hideProgressBar: false,
          closeOnClick: true,
          pauseOnHover: true,
          draggable: true,
          progress: undefined,
          theme: "dark",
          // @mentions open the room they came from
          onClick: () => navigateRef.current(notification.link || (notification.type === 'mention' && notification.relatedId ? `/rooms/${notification.relatedId}` : '/dashboard'))
        });
      };

      const handleRateLimited = ({ error }) => toast.warn(error, { toastId: 'rate-limited', theme: 'dark' });

      // The server closes the connection right after this. The message stays until it is closed.
      const handleBlocked = ({ reason }) => {
        logout();
        toast.error(`This account is blocked: ${reason}`, { toastId: 'blocked', autoClose: false, theme: 'dark' });
      };

      socket.on('account-blocked', handleBlocked);
      socket.on('new-notification', handleNewNotification);
      socket.on('rate-limited', handleRateLimited);

      return () => {
        socket.off('account-blocked', handleBlocked);
        socket.off('new-notification', handleNewNotification);
        socket.off('rate-limited', handleRateLimited);
        socket.disconnect();
      };
    } else {
      // Disconnect if logged out
      socket.disconnect();
    }
  }, [isAuthenticated, userId, logout]);

  return (
    <VoiceProvider>
      <ServerStatusBanner />
      <Navbar />
      <main className="app-content">
        <PageError page={pathname}>
          <Suspense fallback={<div className="ui-page"><Loading what="Opening the page" full /></div>}>
            <Routes>
              {/* Public Routes */}
              <Route path="/" element={<HomePage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/auth/google/callback" element={<GoogleCallbackPage />} />
              <Route path="/gallery" element={<GalleryPage />} />

              {/* Private Routes */}
              <Route path="/dashboard" element={<PrivateRoute><DashboardPage /></PrivateRoute>} />

              {/* Assessment Route */}
              <Route path="/assessment/:skill" element={<PrivateRoute><AssessmentPage /></PrivateRoute>} />

              {/* EXISTING: My Profile */}
              <Route path="/profile" element={<PrivateRoute><ProfilePage /></PrivateRoute>} />

              {/* NEW: View Other Profile */}
              <Route path="/profile/:userId" element={<PrivateRoute><ProfilePage /></PrivateRoute>} />

              <Route path="/forum" element={<PrivateRoute><ForumPage /></PrivateRoute>} />

              <Route path="/friends" element={<PrivateRoute><FriendsPage /></PrivateRoute>} />
              <Route path="/appearance" element={<AppearancePage />} />
              <Route path="/admin" element={<PrivateRoute><AdminPage /></PrivateRoute>} />
              <Route path="/open/:slug" element={<PrivateRoute><OpenAppPage /></PrivateRoute>} />

              {/* Code battles */}
              <Route path="/battle" element={<PrivateRoute><BattlePage /></PrivateRoute>} />
              <Route path="/battle/join/:code" element={<PrivateRoute><BattleJoin /></PrivateRoute>} />
              <Route path="/battle/m/:matchId" element={<PrivateRoute><BattleArena /></PrivateRoute>} />

              {/* Room and Project Routes */}
              <Route path="/rooms/:roomId" element={<PrivateRoute><RoomPage /></PrivateRoute>} />
              <Route path="/projects/:projectId" element={<PrivateRoute><IDEPage /></PrivateRoute>} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
        </PageError>
      </main>
      <AISidebar />
      <VoiceOverlay />
    </VoiceProvider>
  );
};

const App = () => {
  return (
    // Note: Ensure your <AuthProvider> wraps <App /> in your index.js file
    <Router>
      <AppearanceProvider>
        <ToastContainer />
        <AppContent />
      </AppearanceProvider>
    </Router>
  );
};

export default App;