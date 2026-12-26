import Link from "next/link";
import { PostTitle } from "@/components/blog-post-header";
import { sortedPosts, formatDate } from "@/lib/blog";

const description =
  "Release notes and writing from the Glove project — what shipped, why it exists, and what it is for.";

export const metadata = {
  title: "Blog",
  description,
  openGraph: {
    type: "website",
    siteName: "Glove",
    title: "The Glove blog",
    description,
    url: "/blog",
    images: [{ url: "/og/blog.jpg", width: 1200, height: 630, alt: "The Glove blog" }],
  },
  twitter: {
    card: "summary_large_image" as const,
    title: "The Glove blog",
    description,
    images: ["/og/blog.jpg"],
  },
};

export default function BlogIndexPage() {
  return (
    <div className="docs-content">
      <h1>Blog</h1>

      <p>
        Release notes and writing from the Glove project — what shipped, why it
        exists, and what it is actually for. For the change-by-change record,
        see the{" "}
        <a href="https://github.com/porkytheblack/glove/blob/main/CHANGELOG.md">
          changelog
        </a>
        .
      </p>

      <div className="blog-list">
        {sortedPosts.map((post) => (
          <Link key={post.slug} href={`/blog/${post.slug}`} className="blog-card">
            <div className="blog-card-meta">
              <time dateTime={post.date}>{formatDate(post.date)}</time>
              <span className="blog-dot" />
              <span>{post.readingTime} min read</span>
            </div>
            <h2>
              <PostTitle post={post} />
            </h2>
            <p>{post.summary}</p>
            <div className="blog-tags">
              {post.tags.map((tag) => (
                <span key={tag}>{tag}</span>
              ))}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
