package dev.unobase.starter.email;

/**
 * Sends the {@code send_email} jobs (docs/email.md): over SMTP ({@link SmtpMailer}), or to the log when no SMTP server
 * is set ({@link LogMailer}). A project may declare its own bean instead, e.g. for a provider's HTTP API.
 */
public interface Mailer {

    /** The job kind of an email: enqueued by {@code ub_email.send()} in SQL. */
    String SEND_EMAIL = "send_email";

    /** For the startup log, e.g. {@code smtp (smtp.example.com:587, starttls)}. */
    String description();

    /** Sends one email. Throws when it can't: the job is retried. */
    void send(EmailMessage message) throws Exception;
}
