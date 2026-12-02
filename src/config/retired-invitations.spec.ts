import { validateEnvironment } from './environment.js';

describe('invitaciones retiradas, sin conexiones ni cambios de datos',()=>{
  it.each([true,'true','1','yes','',null])('no permite habilitar el módulo retirado: %p',value=>{
    expect(()=>validateEnvironment({INVITATIONS_ENABLED:value})).toThrow('INVITATIONS_ENABLED');
  });
  it('tolera perfiles antiguos deshabilitados sin incorporar configuración de invitaciones',()=>{
    for(const raw of [{},{INVITATIONS_ENABLED:'false'},{INVITATIONS_ENABLED:false}]) {
      const config=validateEnvironment(raw);
      expect(config).not.toHaveProperty('INVITATIONS_ENABLED');
      expect(config).not.toHaveProperty('INVITATION_OUTBOX_KEY');
    }
  });
});
