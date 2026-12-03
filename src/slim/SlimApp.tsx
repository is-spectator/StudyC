import { useEffect } from "react";
import { useAuth } from "../auth/AuthProvider";
import AuthGate from "../auth/AuthGate";
import StudyWorkspace from "../study/StudyWorkspace";
import "./integration.css";
export default function SlimApp() {
  return (
    <AuthGate>
      <Visit />
      <StudyWorkspace slim />
    </AuthGate>
  );
}

function Visit() {
  const auth = useAuth();
  useEffect(() => {
    void auth
      .request("/v1/study/learning-events", {
        method: "POST",
        body: { kind: "learning_visit", operationId: crypto.randomUUID() },
      })
      .catch(() => {});
  }, [auth.request]);
  return null;
}
