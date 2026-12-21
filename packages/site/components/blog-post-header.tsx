import Link from "next/link";
import { formatDate, type BlogPost } from "@/lib/blog";

/**
 * A post's title for the page and the index. When the post names a
 * `titleCode`, that part of the title is set in code type; metadata and
 * social cards keep using the plain `title` string.
 */
export function PostTitle({ post }: { post: BlogPost }) {
  const at = post.titleCode ? post.title.indexOf(post.titleCode) : -1;
  if (!post.titleCode || at < 0) return <>{post.title}</>;
  return (
    <>
      {post.title.slice(0, at)}
      <code>{post.titleCode}</code>
      {post.title.slice(at + post.titleCode.length)}
    </>
  );
}

/**
 * Back link + dateline + title for a post. Lives here rather than in the
 * blog layout because the layout also wraps the index, where a "← Blog"
 * link would point at the page you are already on.
 */
export function BlogPostHeader({ post }: { post: BlogPost }) {
  return (
    <>
      <Link href="/blog" className="blog-back">
        ← Blog
      </Link>
      <div className="blog-post-meta">
        <time dateTime={post.date}>{formatDate(post.date)}</time>
        <span className="blog-dot" />
        <span>{post.readingTime} min read</span>
      </div>
      <h1>
        <PostTitle post={post} />
      </h1>
    </>
  );
}
