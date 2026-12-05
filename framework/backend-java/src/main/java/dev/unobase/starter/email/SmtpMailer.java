package dev.unobase.starter.email;

import java.nio.charset.StandardCharsets;
import java.util.Properties;

import dev.unobase.starter.UnobaseProperties;
import jakarta.mail.internet.MimeMessage;
import org.springframework.mail.javamail.JavaMailSenderImpl;
import org.springframework.mail.javamail.MimeMessageHelper;

/** Sends emails over SMTP ({@code UB_SMTP_*}, docs/email.md), like the Node backend (nodemailer). */
public class SmtpMailer implements Mailer {

    private final JavaMailSenderImpl sender = new JavaMailSenderImpl();
    private final String from;
    private final String description;

    public SmtpMailer(UnobaseProperties.Email email) {
        UnobaseProperties.Email.Smtp smtp = email.getSmtp();
        this.from = email.getFrom();
        this.description = "smtp (" + smtp.getHost() + ":" + smtp.getPort() + ", " + smtp.getSecurity() + ")";
        sender.setHost(smtp.getHost());
        sender.setPort(smtp.getPort());
        sender.setDefaultEncoding(StandardCharsets.UTF_8.name());
        Properties props = sender.getJavaMailProperties();
        props.put("mail.smtp.connectiontimeout", "10000");
        props.put("mail.smtp.timeout", "30000");
        props.put("mail.smtp.writetimeout", "30000");
        if (!smtp.getUsername().isEmpty()) {
            sender.setUsername(smtp.getUsername());
            sender.setPassword(smtp.getPassword());
            props.put("mail.smtp.auth", "true");
        }
        switch (smtp.getSecurity()) {
            case "tls" -> props.put("mail.smtp.ssl.enable", "true");
            case "starttls" -> {
                props.put("mail.smtp.starttls.enable", "true");
                props.put("mail.smtp.starttls.required", "true");
            }
            default -> {
                // none: plain SMTP (e.g. Mailpit)
            }
        }
    }

    @Override
    public String description() {
        return description;
    }

    @Override
    public void send(EmailMessage message) throws Exception {
        MimeMessage mime = sender.createMimeMessage();
        boolean html = message.html() != null;
        MimeMessageHelper helper = new MimeMessageHelper(mime, html, StandardCharsets.UTF_8.name());
        helper.setFrom(from);
        helper.setTo(message.to());
        helper.setSubject(message.subject());
        if (html) {
            helper.setText(message.text(), message.html());
        } else {
            helper.setText(message.text());
        }
        sender.send(mime);
    }
}
