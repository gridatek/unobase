package dev.unobase.starter.email;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.icegreen.greenmail.junit5.GreenMailExtension;
import com.icegreen.greenmail.util.GreenMailUtil;
import com.icegreen.greenmail.util.ServerSetupTest;
import dev.unobase.starter.UnobaseProperties;
import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeMessage;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import tools.jackson.databind.ObjectMapper;

/**
 * Email (docs/email.md): the settings, the send_email payload, and sending over SMTP to a real server in the test
 * process (GreenMail). Like the Node backend's email.test.ts and email.it.ts.
 */
class EmailTest {

    @RegisterExtension
    static final GreenMailExtension SMTP = new GreenMailExtension(ServerSetupTest.SMTP);

    private static final ObjectMapper JSON = new ObjectMapper();

    @Test
    void withoutAnSmtpServerEmailsAreLoggedAndAnySenderWillDo() {
        UnobaseProperties.Email email = new UnobaseProperties().getEmail();
        email.check();
        assertThat(email.getFrom()).isEqualTo("Unobase <no-reply@localhost>");
        assertThat(email.getSmtp().getPort()).isEqualTo(587);
        assertThat(email.getSmtp().getSecurity()).isEqualTo("starttls");
        assertThat(new LogMailer().description()).isEqualTo("log (no UB_SMTP_HOST)");
    }

    @Test
    void withAnSmtpServerTheSenderIsRequiredAndTheSecurityChecked() {
        UnobaseProperties.Email email = new UnobaseProperties().getEmail();
        email.getSmtp().setHost("smtp.example.com");
        assertThatThrownBy(email::check).hasMessage("UB_EMAIL_FROM is required with UB_SMTP_HOST");
        assertThatThrownBy(() -> email.getSmtp().setSecurity("ssl"))
                .hasMessage("UB_SMTP_SECURITY must be one of starttls, tls, none, got: ssl");
        assertThatThrownBy(() -> email.getSmtp().setPort(0)).hasMessage("UB_SMTP_PORT must be a port number, got: 0");
        email.setFrom("App <no-reply@example.com>");
        email.check();
        assertThat(new SmtpMailer(email).description()).isEqualTo("smtp (smtp.example.com:587, starttls)");
    }

    @Test
    void aPayloadNeedsToSubjectAndTextStringsHtmlIsOptional() throws Exception {
        assertThat(EmailMessage.of(JSON.readTree("{\"to\":\"a@b.c\",\"subject\":\"s\",\"text\":\"t\"}")))
                .isEqualTo(new EmailMessage("a@b.c", "s", "t", null));
        assertThat(EmailMessage.of(JSON.readTree("{\"to\":\"a@b.c\",\"subject\":\"s\",\"text\":\"t\",\"html\":\"<p>t</p>\"}")).html())
                .isEqualTo("<p>t</p>");
        assertThatThrownBy(() -> EmailMessage.of(JSON.readTree("{\"to\":\"a@b.c\",\"subject\":\"s\"}")))
                .hasMessageContaining("needs \"to\", \"subject\" and \"text\"");
        assertThatThrownBy(() -> EmailMessage.of(null)).hasMessageContaining("needs \"to\", \"subject\" and \"text\"");
        assertThatThrownBy(() -> EmailMessage.of(JSON.readTree("{\"to\":\"a@b.c\",\"subject\":\"s\",\"text\":\"t\",\"html\":1}")))
                .hasMessageContaining("\"html\" must be a string");
    }

    @Test
    void sendsTextAndHtmlOverSmtpFromTheSender() throws Exception {
        UnobaseProperties.Email email = new UnobaseProperties().getEmail();
        email.getSmtp().setHost("localhost");
        email.getSmtp().setPort(SMTP.getSmtp().getPort());
        email.getSmtp().setSecurity("none");
        email.setFrom("Unobase Test <no-reply@example.com>");
        email.check();

        new SmtpMailer(email).send(new EmailMessage("me@example.com", "Héllo", "Hi there", "<p>Hi <b>there</b></p>"));
        new SmtpMailer(email).send(new EmailMessage("you@example.com", "Plain", "Only text", null));

        MimeMessage[] received = SMTP.getReceivedMessages();
        assertThat(received).hasSize(2);
        assertThat(received[0].getSubject()).isEqualTo("Héllo");
        assertThat(received[0].getFrom()).containsExactly(new InternetAddress("no-reply@example.com", "Unobase Test"));
        assertThat(received[0].getAllRecipients()).containsExactly(new InternetAddress("me@example.com"));
        String body = GreenMailUtil.getBody(received[0]);
        assertThat(body).contains("Hi there").contains("<p>Hi <b>there</b></p>");
        assertThat(GreenMailUtil.getBody(received[1]).trim()).isEqualTo("Only text");
    }
}
