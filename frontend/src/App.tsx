import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useParams } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider } from './context/ToastContext';
import { ClassProvider } from './context/ClassContext';
import { HomeworkProvider } from './context/HomeworkContext';
import { NotificationProvider } from './context/NotificationContext';
import InstructorClass from './pages/instructor/Class';
import InstructorClassDetail from './pages/instructor/ClassDetail';
import InstructorHomework from './pages/instructor/Homework';
import JoinClass from './pages/student/JoinClass';
import Layout from './components/Layout';
import ProtectedRoute from './components/ProtectedRoute';
import LoginRegister from './pages/auth/LoginRegister';
import StudentDashboard from './pages/student/Dashboard';
import PersonalPage from './pages/student/PersonalPage';
import SettingsPage from './pages/student/SettingsPage';
import ProblemList from './pages/student/ProblemList';
import ProblemSolve from './pages/student/ProblemSolve';
import ClassDetail from './pages/student/ClassDetail';
import HomeworkDetail from './pages/student/HomeworkDetail';
import HomeworkList from './pages/student/HomeworkList';
import Contest from './pages/student/Contest';
import Submission from './pages/student/Submission';
import ClassPage from './pages/student/Class';
import InstructorDashboard from './pages/instructor/Dashboard';
import InstructorContest from './pages/instructor/Contest';
import InstructorStudent from './pages/instructor/Student';
import CalendarPage from './pages/calendar/CalendarPage';
import NotFoundPage from './pages/NotFound';
import { useRegisteredContestLock } from './context/lockdownStore';
import { notifyGlobalToast } from './context/ToastContext';

function ProblemRedirect() {
  const { id } = useParams();
  const { user } = useAuth();
  const target = user?.role === 'instructor' ? `/instructor/problem/${id}` : `/student/problem/${id}`;
  return <Navigate to={target} replace />;
}

function ProblemsRedirect() {
  const { user } = useAuth();
  const target = user?.role === 'instructor' ? '/instructor/problems' : '/student/problems';
  return <Navigate to={target} replace />;
}

function StudentContestRestrictedRoute({ children }: { children: React.ReactNode }) {
  const { locked, isLoading } = useRegisteredContestLock();

  useEffect(() => {
    if (locked) {
      notifyGlobalToast('Kho bài tập và Bài nộp bị khóa trong suốt thời gian kỳ thi.', 'error');
    }
  }, [locked]);

  if (isLoading) {
    return (
      <div className="h-screen flex items-center justify-center">
        <div className="w-8 h-8 rounded-full border-4 border-(--ws-border) border-t-(--ws-accent) animate-spin" />
      </div>
    );
  }

  if (locked) return <Navigate to="/student/contest" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
      <AuthProvider>
        <NotificationProvider>
        <ClassProvider>
        <HomeworkProvider>
        <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginRegister />} />
          <Route path="/" element={<Navigate to="/login" replace />} />

          {/* ── Student Routes ─────────────────────────────────────────────── */}
          <Route path="/student" element={<ProtectedRoute allowedRole="student"><Layout><Navigate to="/student/dashboard" replace /></Layout></ProtectedRoute>} />
          <Route path="/student/dashboard" element={<ProtectedRoute allowedRole="student"><Layout><StudentDashboard /></Layout></ProtectedRoute>} />

          {/* Sidebar: Bài tập — tổng hợp từ tất cả lớp */}
          <Route path="/student/homeworks" element={<ProtectedRoute allowedRole="student"><Layout><HomeworkList /></Layout></ProtectedRoute>} />

          {/* Lớp học → Chi tiết lớp → Bài tập → Làm bài */}
          <Route path="/student/class" element={<ProtectedRoute allowedRole="student"><Layout><ClassPage /></Layout></ProtectedRoute>} />
          <Route path="/student/class/:classId" element={<ProtectedRoute allowedRole="student"><Layout><ClassDetail /></Layout></ProtectedRoute>} />
          <Route path="/student/class/:classId/homework/:homeworkId" element={<ProtectedRoute allowedRole="student"><Layout><HomeworkDetail /></Layout></ProtectedRoute>} />
          <Route path="/student/class/:classId/homework/:homeworkId/problem/:problemId" element={<ProtectedRoute allowedRole="student"><Layout fullBleed><ProblemSolve /></Layout></ProtectedRoute>} />

          {/* Kỳ thi → Làm bài thi (mang theo contestId để kiểm tra thời gian, quyền và chống gian lận) */}
          <Route path="/student/contest/:contestId/problem/:problemId" element={<ProtectedRoute allowedRole="student"><Layout fullBleed><ProblemSolve /></Layout></ProtectedRoute>} />

          <Route path="/student/problems" element={<ProtectedRoute allowedRole="student"><Layout><StudentContestRestrictedRoute><ProblemList /></StudentContestRestrictedRoute></Layout></ProtectedRoute>} />
          <Route path="/student/problem/:id" element={<ProtectedRoute allowedRole="student"><Layout fullBleed><StudentContestRestrictedRoute><ProblemSolve /></StudentContestRestrictedRoute></Layout></ProtectedRoute>} />

          <Route path="/student/contest" element={<ProtectedRoute allowedRole="student"><Layout><Contest /></Layout></ProtectedRoute>} />
          <Route path="/student/calendar" element={<ProtectedRoute allowedRole="student"><Layout><CalendarPage userRole="student" /></Layout></ProtectedRoute>} />
          <Route path="/student/submission" element={<ProtectedRoute allowedRole="student"><Layout><StudentContestRestrictedRoute><Submission /></StudentContestRestrictedRoute></Layout></ProtectedRoute>} />
          <Route path="/student/submissions" element={<ProtectedRoute allowedRole="student"><Layout><StudentContestRestrictedRoute><Submission /></StudentContestRestrictedRoute></Layout></ProtectedRoute>} />
          <Route path="/student/profile" element={<ProtectedRoute allowedRole="student"><Layout><PersonalPage /></Layout></ProtectedRoute>} />
          <Route path="/student/settings" element={<ProtectedRoute allowedRole="student"><Layout><SettingsPage /></Layout></ProtectedRoute>} />

          {/* ── Instructor Routes ──────────────────────────────────────────── */}
          <Route path="/instructor" element={<ProtectedRoute allowedRole="instructor"><Layout><Navigate to="/instructor/dashboard" replace /></Layout></ProtectedRoute>} />
          <Route path="/instructor/dashboard" element={<ProtectedRoute allowedRole="instructor"><Layout><InstructorDashboard /></Layout></ProtectedRoute>} />
          <Route path="/instructor/classes" element={<ProtectedRoute allowedRole="instructor"><Layout><InstructorClass /></Layout></ProtectedRoute>} />
          <Route path="/instructor/class/:classId" element={<ProtectedRoute allowedRole="instructor"><Layout><InstructorClassDetail /></Layout></ProtectedRoute>} />
          <Route path="/instructor/classes/:classId" element={<ProtectedRoute allowedRole="instructor"><Layout><InstructorClassDetail /></Layout></ProtectedRoute>} />
          <Route path="/instructor/calendar" element={<ProtectedRoute allowedRole="instructor"><Layout><CalendarPage userRole="instructor" /></Layout></ProtectedRoute>} />
          <Route path="/instructor/contest" element={<ProtectedRoute allowedRole="instructor"><Layout><InstructorContest /></Layout></ProtectedRoute>} />
          <Route path="/instructor/students" element={<ProtectedRoute allowedRole="instructor"><Layout><InstructorStudent /></Layout></ProtectedRoute>} />
          <Route path="/instructor/homework" element={<ProtectedRoute allowedRole="instructor"><Layout><InstructorHomework /></Layout></ProtectedRoute>} />
          <Route path="/instructor/problems" element={<ProtectedRoute allowedRole="instructor"><Layout><ProblemList /></Layout></ProtectedRoute>} />
          <Route path="/instructor/problem/:id" element={<ProtectedRoute allowedRole="instructor"><Layout fullBleed><ProblemSolve /></Layout></ProtectedRoute>} />
          <Route path="/instructor/submission" element={<ProtectedRoute allowedRole="instructor"><Layout><Submission /></Layout></ProtectedRoute>} />
          <Route path="/instructor/submissions" element={<ProtectedRoute allowedRole="instructor"><Layout><Submission /></Layout></ProtectedRoute>} />
          <Route path="/instructor/profile" element={<ProtectedRoute allowedRole="instructor"><Layout><PersonalPage /></Layout></ProtectedRoute>} />
          <Route path="/instructor/settings" element={<ProtectedRoute allowedRole="instructor"><Layout><SettingsPage /></Layout></ProtectedRoute>} />

          {/* Invite link: /join/CODE */}
          <Route path="/join/:code" element={<JoinClass />} />

          {/* Fallback role-aware redirects for legacy or direct problem links */}
          <Route path="/problem/:id" element={<ProblemRedirect />} />
          <Route path="/problems" element={<ProblemsRedirect />} />

          {/* Catch all */}
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
        </BrowserRouter>
        </HomeworkProvider>
        </ClassProvider>
        </NotificationProvider>
      </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
