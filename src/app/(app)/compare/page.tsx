import { CompareClient } from "@/components/CompareClient";
import { getCompareCatalog } from "@/lib/compare";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Compare Free AI Models",
  description: "Compare free-access properties of up to six AI models side by side.",
  robots: { index: false, follow: false },
};

export default function ComparePage() {
  const { models, total } = getCompareCatalog();
  return <CompareClient models={models} totalModels={total} />;
}
