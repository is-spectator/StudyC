import AuthGate from "../auth/AuthGate";
import StudyWorkspace from "../study/StudyWorkspace";
import "./integration.css";
export default function SlimApp() {
  return (
    <AuthGate>
      <StudyWorkspace slim />
    </AuthGate>
  );
}
