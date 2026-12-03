import type { Metadata } from "next";

export const metadata: Metadata = { title: "Local AI" };

export default function AiLayout({ children }: { children: React.ReactNode }) {
  return children;
}
