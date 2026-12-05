package dev.unobase.starter.email;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Without an SMTP server (local development): each email is written to the log, like the Node backend. */
public class LogMailer implements Mailer {

    private static final Logger log = LoggerFactory.getLogger(LogMailer.class);

    @Override
    public String description() {
        return "log (no UB_SMTP_HOST)";
    }

    @Override
    public void send(EmailMessage message) {
        log.info("Unobase: email to {}: {}\n{}", message.to(), message.subject(), message.text());
    }
}
