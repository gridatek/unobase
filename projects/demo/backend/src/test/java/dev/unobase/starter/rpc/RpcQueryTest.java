package dev.unobase.starter.rpc;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Set;

import org.junit.jupiter.api.Test;

/** The SQL that calls an exposed function, the same as the Node backend's (endpoints.test.ts). */
class RpcQueryTest {

    private static final String BODY = "CAST(:body AS jsonb)";

    @Test
    void aFunctionReturningARowIsCalledAsAValueSoNoRowIsNull() {
        RpcFunction fn = new RpcFunction("find", false, "c", "private.projects",
                List.of(new RpcFunction.Arg("id", "uuid", false)));
        assertThat(fn.querySql(Set.of("id")))
                .isEqualTo("SELECT CAST(to_jsonb(public.\"find\"(\"id\" => CAST((" + BODY + " ->> 'id') AS uuid))) AS text)");
    }

    @Test
    void aSetOfRowsIsAggregatedIntoAnArray() {
        RpcFunction fn = new RpcFunction("list", true, "c", "private.projects", List.of());
        assertThat(fn.querySql(Set.of()))
                .isEqualTo("SELECT CAST(coalesce(jsonb_agg(to_jsonb(r)), CAST('[]' AS jsonb)) AS text) FROM public.\"list\"() AS r");
    }
}
