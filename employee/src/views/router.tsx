import { lazy, type ReactNode } from "react";
import { createBrowserRouter, Navigate, useSearchParams } from "react-router";
import ErrorPage from "./error";
import MemberNavigation from "./member-navigation";

const ServiceOrderPage = lazy(() => import("./service-orders"));
const ClubOperations = lazy(() => import("./club-operations"));
const AdjustmentApprovals = lazy(() => import("./club-financial/approvals"));
const MemberBalance = lazy(() => import("./club-financial/balance"));
const ClubDispatch = lazy(() => import("./club-dispatch"));
const GiftClaims = lazy(() => import("./gift-claims"));
const ClaimBoard = lazy(() => import("./claim-board"));
const ClubAssignments = lazy(() => import("./club-assignments"));

function BusinessPage({ scope, children }: { scope: "dispatch" | "board" | "mine"; children: ReactNode }) {
  const [params] = useSearchParams();
  return ["daily_run", "companionship"].includes(params.get("business") ?? "") ? <ServiceOrderPage scope={scope} /> : children;
}

export default createBrowserRouter([
  {
    element: <MemberNavigation />,
    children: [{
      errorElement: <ErrorPage />,
      children: [
        { index: true, element: <main className="member-home" aria-label="首页" /> },
        { path: "/workspace", element: <Navigate to="/club/assignments" replace /> },
        { path: "/claim-board", element: <BusinessPage scope="board"><GiftClaims legacyClaimPath="/club/heart-claims" /></BusinessPage> },
        { path: "/club/gift-claims", element: <GiftClaims legacyClaimPath="/club/heart-claims" /> },
        { path: "/club/heart-claims", element: <ClaimBoard /> },
        { path: "/club/assignments", element: <BusinessPage scope="mine"><ClubAssignments /></BusinessPage> },
        { path: "/club/dispatch", element: <BusinessPage scope="dispatch"><ClubDispatch /></BusinessPage> },
        { path: "/club/operations", element: <ClubOperations /> },
        { path: "/club/financial-adjustments", element: <AdjustmentApprovals /> },
        { path: "/club/balance", element: <MemberBalance /> },
      ],
    }],
  },
], {
  basename: import.meta.env.BASE_URL,
});
