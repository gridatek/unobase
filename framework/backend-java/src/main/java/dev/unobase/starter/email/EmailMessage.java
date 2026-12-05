package dev.unobase.starter.email;

import tools.jackson.databind.JsonNode;

/**
 * One email, as {@code ub_email.send()} puts it in a {@code send_email} job's payload (docs/email.md).
 *
 * @param html optional: null for a plain text email
 */
public record EmailMessage(String to, String subject, String text, String html) {

    /** Reads and checks a payload: ub_email.send() writes it, but a job can also be enqueued by hand. Like the Node backend. */
    public static EmailMessage of(JsonNode payload) {
        JsonNode to = payload == null ? null : payload.get("to");
        JsonNode subject = payload == null ? null : payload.get("subject");
        JsonNode text = payload == null ? null : payload.get("text");
        if (to == null || !to.isString() || subject == null || !subject.isString() || text == null || !text.isString()) {
            throw new IllegalArgumentException(
                    "A send_email job needs \"to\", \"subject\" and \"text\" strings: enqueue it with ub_email.send()");
        }
        JsonNode html = payload.get("html");
        if (html != null && !html.isNull() && !html.isString()) {
            throw new IllegalArgumentException("A send_email job's \"html\" must be a string");
        }
        return new EmailMessage(to.asString(), subject.asString(), text.asString(),
                html == null || html.isNull() ? null : html.asString());
    }
}
