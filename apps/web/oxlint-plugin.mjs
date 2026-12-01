const message = 'Do not annotate await response.json() with a non-unknown type; parse or validate the payload instead.';

const plugin = {
  meta: { name: 'gymtrack' },
  rules: {
    'no-typed-json': {
      meta: { messages: { typedJson: message } },
      create(context) {
        return {
          VariableDeclarator(node) {
            const annotation = node.id.typeAnnotation?.typeAnnotation;
            if (!annotation || annotation.type === 'TSUnknownKeyword' || node.init?.type !== 'AwaitExpression') return;
            const call = node.init.argument;
            if (call.type !== 'CallExpression' || call.callee.type !== 'MemberExpression') return;
            const property = call.callee.property;
            if (property.name === 'json' || property.value === 'json') {
              context.report({ node, messageId: 'typedJson' });
            }
          },
        };
      },
    },
  },
};

export default plugin;
