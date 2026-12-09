import { Link, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../store/auth.store';

export default function Navbar() {
  const { user, isAuthenticated, logout } = useAuthStore();
  const navigate = useNavigate();

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <nav className="bg-primary-900 text-white shadow-lg sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="flex items-center justify-between h-16">
          <Link to="/" className="flex items-center gap-2 font-bold text-xl tracking-wide">
            <span className="bg-white text-primary-900 rounded-md p-1 flex items-center justify-center">
              <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="4" y="3" width="16" height="14" rx="3" />
                <path d="M4 11h16" />
                <circle cx="8.5" cy="14" r="1" fill="currentColor" />
                <circle cx="15.5" cy="14" r="1" fill="currentColor" />
                <path d="M8 17l-2.5 4M16 17l2.5 4M7 20h10" />
              </svg>
            </span>
            <span>Railway</span>
          </Link>

          <div className="flex items-center gap-1 sm:gap-2">
            <Link to="/search" className="px-3 py-2 rounded-lg text-sm font-medium hover:bg-primary-800 transition-colors">
              Search
            </Link>

            {isAuthenticated ? (
              <>
                <Link to="/bookings" className="px-3 py-2 rounded-lg text-sm font-medium hover:bg-primary-800 transition-colors">
                  My Bookings
                </Link>
                <Link to="/admin" className="px-3 py-2 rounded-lg text-sm font-medium hover:bg-primary-800 transition-colors">
                  Admin
                </Link>
                <div className="flex items-center gap-2 ml-2 pl-2 border-l border-primary-700">
                  <span className="text-sm hidden sm:inline text-primary-200">
                    {user?.firstName}
                  </span>
                  <button
                    onClick={handleLogout}
                    className="px-3 py-1.5 rounded-lg text-sm font-medium bg-primary-800 hover:bg-primary-700 transition-colors"
                  >
                    Logout
                  </button>
                </div>
              </>
            ) : (
              <Link to="/login" className="px-3 py-1.5 rounded-lg text-sm font-medium bg-accent-700 hover:bg-accent-600 transition-colors">
                Login
              </Link>
            )}
          </div>
        </div>
      </div>
    </nav>
  );
}
