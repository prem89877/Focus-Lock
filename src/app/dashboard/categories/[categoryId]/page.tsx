import { CategoryDetail } from "../../../../features/categories/categories.tsx";

export const metadata = { title: "Category · FocusLock" };

export default async function CategoryPage({ params }: { params: Promise<{ categoryId: string }> }) {
  const { categoryId } = await params;
  return <CategoryDetail categoryId={categoryId} />;
}
