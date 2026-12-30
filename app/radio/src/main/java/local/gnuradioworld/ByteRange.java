package local.gnuradioworld;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The part of a file that a Range header asks for: "bytes=a-b", "bytes=a-" or
 * "bytes=-n". Any other header is ignored and the whole file is sent, as HTTP
 * allows. At most 18 digits, so that no number can be too big for a long: other
 * apps on the phone can reach LocalServer, and one bad request must not end it.
 */
final class ByteRange {
    private static final Pattern FORM = Pattern.compile("bytes=(\\d{0,18})-(\\d{0,18})");

    final long start, end; // both inclusive
    final boolean partial, satisfiable;

    private ByteRange(long start, long end, boolean partial, boolean satisfiable) {
        this.start = start; this.end = end; this.partial = partial; this.satisfiable = satisfiable;
    }

    static ByteRange of(String header, long total) {
        ByteRange whole = new ByteRange(0, total - 1, false, true);
        Matcher m = header == null ? null : FORM.matcher(header.trim());
        if (m == null || !m.matches()) return whole;
        String a = m.group(1), b = m.group(2);
        if (a.isEmpty() && b.isEmpty()) return whole;
        long start = a.isEmpty() ? Math.max(0, total - Long.parseLong(b)) : Long.parseLong(a);
        long end = a.isEmpty() || b.isEmpty() ? total - 1 : Long.parseLong(b);
        if (end < start && !a.isEmpty() && !b.isEmpty()) return whole;
        if (start >= total) return new ByteRange(0, -1, true, false);
        return new ByteRange(start, Math.min(end, total - 1), true, true);
    }

    long length() { return end - start + 1; }
    String contentRange(long total) { return "bytes " + (satisfiable ? start + "-" + end : "*") + "/" + total; }
}
